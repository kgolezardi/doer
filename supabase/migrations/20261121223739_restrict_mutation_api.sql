-- Domain validation happens in the Edge API. Clients cannot bypass it via RPC.
-- The API verifies the caller with Auth, then supplies that verified identity.
create function doer_private.require_writer() returns uuid
language plpgsql stable security invoker set search_path = '' as $$
declare u uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Use the application mutation API' using errcode='42501';
  end if;
  u := (current_setting('request.headers',true)::jsonb->>'x-doer-user')::uuid;
  if u is null then raise exception 'Verified user identity required' using errcode='42501'; end if;
  return u;
end $$;

create or replace function public.doer_commit(p_revision bigint,p_generation bigint,p_id uuid,p_request jsonb,p_status text,p_changes jsonb,p_conflict jsonb default null,p_resolve uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare u uuid := doer_private.require_writer(); a public.account_settings; receipt doer_private.mutation_receipts; c jsonb; outcome jsonb;
begin
  select * into a from public.account_settings where id=u for update;
  if not found then raise exception 'Initialize account first'; end if;
  select * into receipt from doer_private.mutation_receipts where user_id=u and id=p_id;
  if found then
    if receipt.request is distinct from p_request then raise exception 'Mutation ID reused with another payload'; end if;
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
  outcome := jsonb_build_object('status',p_status,'revision',a.revision,'generation',a.generation,'conflictId',p_conflict->>'id');
  insert into doer_private.mutation_receipts(user_id,id,request,outcome) values(u,p_id,p_request,outcome);
  return outcome;
end $$;

create or replace function public.doer_restore(p_id uuid,p_revision bigint,p_generation bigint,p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid:=doer_private.require_writer(); a public.account_settings; receipt doer_private.mutation_receipts; t text; r jsonb; outcome jsonb;
begin
  select * into a from public.account_settings where id=u for update;
  select * into receipt from doer_private.mutation_receipts where user_id=u and id=p_id;
  if found then
    if receipt.request is distinct from p_rows then raise exception 'Restore ID reused'; end if;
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
  insert into doer_private.mutation_receipts(user_id,id,request,outcome) values(u,p_id,p_rows,outcome);
  return outcome;
end $$;

revoke all on function public.doer_commit(bigint,bigint,uuid,jsonb,text,jsonb,jsonb,uuid), public.doer_restore(uuid,bigint,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.doer_commit(bigint,bigint,uuid,jsonb,text,jsonb,jsonb,uuid), public.doer_restore(uuid,bigint,bigint,jsonb) to service_role;
