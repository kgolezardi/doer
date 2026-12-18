-- Preserve exact v1 idempotency while dropping redundant successful record payloads.
alter table doer_private.mutation_receipts add column request_hash bytea;
update doer_private.mutation_receipts set request_hash=pg_catalog.sha256(pg_catalog.convert_to(request::text,'UTF8'));
alter table doer_private.mutation_receipts alter column request_hash set not null;
alter table doer_private.mutation_receipts alter column request drop not null;
update doer_private.mutation_receipts set request=null;

create index plays_logical_list on public.plays(user_id,pursuit_id,bucket,sort_order) where deleted_at is null;
create index plays_global_now on public.plays(user_id,now_sort_order) where deleted_at is null and bucket='now';
create index pursuits_logical_list on public.pursuits(user_id,(archived_at is not null),sort_order) where deleted_at is null;
create index moves_logical_list on public.moves(user_id,pursuit_id,day,sort_order) where deleted_at is null;

-- Static shape cache avoids information_schema lookups for every restored row.
create or replace function doer_private.put_row(t text, r jsonb, u uuid) returns void language plpgsql security invoker set search_path = '' as $$
declare fields text[]; cols text; updates text;
begin
  if t not in ('pursuits','plays','moves','daily_statuses','blocks') then raise exception 'Unsupported entity table'; end if;
  fields:=array['id','user_id','created_at','updated_at','deleted_at'];
  fields:=fields || case t
    when 'pursuits' then array['name','sort_order','archived_at']
    when 'plays' then array['pursuit_id','text','bucket','sort_order','now_sort_order','recurrence','completed_on']
    when 'moves' then array['pursuit_id','day','text','sort_order']
    when 'daily_statuses' then array['pursuit_id','day','status']
    when 'blocks' then array['name','allocation_seconds','sort_order']
    else null::text[] end;
  if fields is null then raise exception 'Unsupported entity table'; end if;
  if r->>'user_id' is distinct from u::text then raise exception 'Record ownership cannot be changed' using errcode='42501'; end if;
  if exists(select 1 from jsonb_object_keys(r) k where not k=any(fields)) then raise exception 'Unsupported columns'; end if;
  select string_agg(format('%I',f),','), string_agg(format('%I=excluded.%I',f,f),',') filter(where f not in ('id','user_id')) into cols,updates from unnest(fields) f;
  execute format('insert into public.%1$I(%2$s) select %2$s from jsonb_populate_record(null::public.%1$I,$1) on conflict(user_id,id) do update set %3$s',t,cols,updates) using r;
end $$;

create function public.doer_receipt(p_id uuid,p_request jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid:=doer_private.require_writer(); receipt doer_private.mutation_receipts;
begin
  select * into receipt from doer_private.mutation_receipts where user_id=u and id=p_id;
  if not found then return null; end if;
  if receipt.request_hash is distinct from pg_catalog.sha256(pg_catalog.convert_to(p_request::text,'UTF8')) then raise exception 'Mutation ID reused with another payload' using errcode='22023'; end if;
  return receipt.outcome;
end $$;

create function public.doer_metadata(p_timezone text default 'UTC') returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid:=doer_private.require_user(); a public.account_settings;
begin
  if not exists(select 1 from pg_catalog.pg_timezone_names where name=p_timezone) then raise exception 'Invalid timezone'; end if;
  insert into public.account_settings(id,timezone) values(u,p_timezone) on conflict do nothing;
  select * into a from public.account_settings where id=u;
  return jsonb_build_object('revision',a.revision,'generation',a.generation,'timezone',a.timezone);
end $$;

create function public.doer_read_scope(p_scopes jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid:=doer_private.require_writer(); a public.account_settings; t text; s jsonb; predicate text; items jsonb; rows jsonb:='{}'; total integer:=0;
begin
  select * into a from public.account_settings where id=u;
  if not found then raise exception 'Initialize account first'; end if;
  if jsonb_typeof(p_scopes)<>'array' or jsonb_array_length(p_scopes)>4096 then raise exception 'Invalid read scopes'; end if;
  foreach t in array array['pursuits','plays','moves','daily_statuses','blocks'] loop
    predicate:='false';
    for s in select value from jsonb_array_elements(p_scopes) where value->>'table'=t loop
      if s ? 'id' then predicate:=predicate||format(' or id=%L::uuid',s->>'id');
      elsif s->>'all'='true' and t in ('pursuits','blocks') then predicate:=predicate||' or true';
      elsif t='pursuits' and s ? 'archived' then predicate:=predicate||format(' or (deleted_at is null and (archived_at is not null)=%L::boolean)',s->>'archived');
      elsif t='plays' and s ? 'bucket' then
        predicate:=predicate||format(' or (deleted_at is null and bucket=%L',s->>'bucket');
        if s ? 'pursuitId' then predicate:=predicate||format(' and pursuit_id=%L::uuid',s->>'pursuitId'); end if;
        predicate:=predicate||')';
      elsif t in ('moves','daily_statuses') and s ? 'pursuitId' and s ? 'day' then
        predicate:=predicate||format(' or (deleted_at is null and pursuit_id=%L::uuid and day=%L::date)',s->>'pursuitId',s->>'day');
      else raise exception 'Unsupported read selector'; end if;
    end loop;
    execute format('select coalesce(jsonb_agg(to_jsonb(r) order by id),''[]'') from (select * from public.%I where user_id=$1 and (%s) limit 2049) r',t,predicate) into items using u;
    total:=total+jsonb_array_length(items);
    if total>2048 then raise exception 'Logical list exceeds protocol limits' using errcode='54000'; end if;
    rows:=rows||jsonb_build_object(t,items);
  end loop;
  return jsonb_build_object('rows',rows,'revision',a.revision,'generation',a.generation,'timezone',a.timezone);
end $$;

create or replace function public.doer_commit(p_revision bigint,p_generation bigint,p_id uuid,p_request jsonb,p_status text,p_changes jsonb,p_conflict jsonb default null,p_resolve uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare u uuid := doer_private.require_writer(); a public.account_settings; receipt doer_private.mutation_receipts; c jsonb; outcome jsonb;
begin
  select * into a from public.account_settings where id=u for update;
  if not found then raise exception 'Initialize account first'; end if;
  select * into receipt from doer_private.mutation_receipts where user_id=u and id=p_id;
  if found then
    if receipt.request_hash is distinct from pg_catalog.sha256(pg_catalog.convert_to(p_request::text,'UTF8')) then raise exception 'Mutation ID reused with another payload'; end if;
    return receipt.outcome;
  end if;
  if a.revision<>p_revision or a.generation<>p_generation then raise exception 'Account changed; retry' using errcode='40001'; end if;
  if p_status not in ('applied','conflict','rejected') then raise exception 'Invalid mutation status'; end if;
  if jsonb_typeof(p_changes)<>'array' or jsonb_array_length(p_changes)>10000 then raise exception 'Invalid changes'; end if;
  if p_status<>'applied' and jsonb_array_length(p_changes)<>0 then raise exception 'Unaccepted mutation cannot change records'; end if;
  if p_resolve is not null and not exists(select 1 from public.sync_conflicts where id=p_resolve and user_id=u and status='open') then raise exception 'Conflict no longer open'; end if;
  for c in select * from jsonb_array_elements(p_changes) loop
    if c->'after' is null or c->'after'='null'::jsonb or c->>'id' is distinct from c->'after'->>'id' then raise exception 'Invalid entity change'; end if;
    perform doer_private.put_row(c->>'table',c->'after',u);
  end loop;
  if p_status in ('conflict','rejected') then
    if p_conflict is null then raise exception 'Unaccepted work requires a durable recovery record'; end if;
    insert into public.sync_conflicts(id,user_id,payload,status) values((p_conflict->>'id')::uuid,u,p_conflict::text,'open');
  end if;
  if p_resolve is not null then update public.sync_conflicts set status='resolved' where id=p_resolve and user_id=u; end if;
  update public.account_settings set revision=revision+1 where id=u returning * into a;
  outcome := jsonb_build_object('status',p_status,'revision',a.revision,'generation',a.generation,'conflictId',p_conflict->>'id','message',p_conflict->>'reason');
  insert into doer_private.mutation_receipts(user_id,id,request_hash,outcome) values(u,p_id,pg_catalog.sha256(pg_catalog.convert_to(p_request::text,'UTF8')),outcome);
  return outcome;
end $$;

create or replace function public.doer_restore(p_id uuid,p_revision bigint,p_generation bigint,p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid:=doer_private.require_writer(); a public.account_settings; receipt doer_private.mutation_receipts; t text; r jsonb; outcome jsonb;
begin
  select * into a from public.account_settings where id=u for update;
  select * into receipt from doer_private.mutation_receipts where user_id=u and id=p_id;
  if found then
    if receipt.request_hash is distinct from pg_catalog.sha256(pg_catalog.convert_to(p_rows::text,'UTF8')) then raise exception 'Restore ID reused'; end if;
    return receipt.outcome;
  end if;
  if a.revision is null or a.revision<>p_revision or a.generation<>p_generation then raise exception 'Cloud data changed after the preview. Preview and confirm again.' using errcode='40001'; end if;
  delete from public.plays where user_id=u; delete from public.moves where user_id=u;
  delete from public.daily_statuses where user_id=u; delete from public.blocks where user_id=u; delete from public.pursuits where user_id=u;
  foreach t in array array['pursuits','plays','moves','daily_statuses','blocks'] loop
    if jsonb_typeof(p_rows->t)<>'array' then raise exception 'Missing restore table'; end if;
    for r in select * from jsonb_array_elements(p_rows->t) loop perform doer_private.put_row(t,r,u); end loop;
  end loop;
  update public.sync_conflicts set status='resolved' where user_id=u;
  update public.account_settings set generation=generation+1,revision=revision+1 where id=u returning * into a;
  outcome:=jsonb_build_object('status','applied','revision',a.revision,'generation',a.generation);
  insert into doer_private.mutation_receipts(user_id,id,request_hash,outcome) values(u,p_id,pg_catalog.sha256(pg_catalog.convert_to(p_rows::text,'UTF8')),outcome);
  return outcome;
end $$;

revoke all on function public.doer_receipt(uuid,jsonb),public.doer_read_scope(jsonb) from public,anon,authenticated;
grant execute on function public.doer_receipt(uuid,jsonb),public.doer_read_scope(jsonb) to service_role;
revoke all on function public.doer_metadata(text) from public,anon;
grant execute on function public.doer_metadata(text) to authenticated;
