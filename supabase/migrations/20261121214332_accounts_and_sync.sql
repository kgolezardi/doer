create schema if not exists doer_private;
revoke all on schema doer_private from public, anon, authenticated;

create table public.account_settings (
  id uuid primary key references auth.users(id) on delete cascade,
  user_id uuid generated always as (id) stored,
  timezone text not null default 'UTC', generation bigint not null default 1,
  revision bigint not null default 0
);
create table public.pursuits (
  id uuid not null, user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null, updated_at timestamptz not null, deleted_at timestamptz,
  name text not null check (length(trim(name)) > 0), sort_order integer not null check (sort_order >= 0), archived_at timestamptz,
  primary key(user_id,id)
);
create table public.plays (
  id uuid not null, user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null, updated_at timestamptz not null, deleted_at timestamptz,
  pursuit_id uuid not null, text text not null check(length(trim(text)) > 0), bucket text not null check(bucket in ('now','later','played')),
  sort_order integer not null check(sort_order >= 0), now_sort_order integer check(now_sort_order >= 0),
  recurrence text check(recurrence = 'daily'), completed_on date,
  primary key(user_id,id), foreign key(user_id,pursuit_id) references public.pursuits(user_id,id) deferrable initially deferred
);
create table public.moves (
  id uuid not null, user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null, updated_at timestamptz not null, deleted_at timestamptz,
  pursuit_id uuid not null, day date not null, text text not null check(length(trim(text)) > 0), sort_order integer not null check(sort_order >= 0),
  primary key(user_id,id), foreign key(user_id,pursuit_id) references public.pursuits(user_id,id) deferrable initially deferred
);
create table public.daily_statuses (
  id uuid not null, user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null, updated_at timestamptz not null, deleted_at timestamptz,
  pursuit_id uuid not null, day date not null, status text not null check(status in ('thought','moved')),
  primary key(user_id,id), foreign key(user_id,pursuit_id) references public.pursuits(user_id,id) deferrable initially deferred
);
create unique index daily_status_active on public.daily_statuses(user_id,pursuit_id,day) where deleted_at is null;
create table public.blocks (
  id uuid not null, user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null, updated_at timestamptz not null, deleted_at timestamptz,
  name text not null check(length(trim(name)) > 0), allocation_seconds integer not null check(allocation_seconds >= 60), sort_order integer not null check(sort_order >= 0),
  primary key(user_id,id)
);
create table public.sync_conflicts (
  id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade,
  payload text not null, status text not null check(status in ('open','resolved')) default 'open'
);
create index sync_conflicts_user on public.sync_conflicts(user_id,status);
create table doer_private.mutation_receipts (
  user_id uuid not null references auth.users(id) on delete cascade, id uuid not null,
  request jsonb not null, outcome jsonb not null, created_at timestamptz not null default now(), primary key(user_id,id)
);

do $$ declare t text; begin
  foreach t in array array['account_settings','pursuits','plays','moves','daily_statuses','blocks','sync_conflicts'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from anon, authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('create policy own_rows on public.%I for select to authenticated using (user_id = (select auth.uid()))',t);
    execute format('alter table public.%I replica identity full',t);
  end loop;
end $$;

create function doer_private.require_user() returns uuid language plpgsql stable security invoker set search_path = '' as $$
begin if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if; return auth.uid(); end $$;

create function public.doer_snapshot(p_timezone text default 'UTC') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := doer_private.require_user(); a public.account_settings; rows jsonb := '{}'::jsonb; t text; items jsonb;
begin
  if not exists(select 1 from pg_catalog.pg_timezone_names where name=p_timezone) then raise exception 'Invalid timezone'; end if;
  insert into public.account_settings(id,timezone) values(u,p_timezone) on conflict do nothing;
  select * into a from public.account_settings where id=u;
  foreach t in array array['pursuits','plays','moves','daily_statuses','blocks'] loop
    execute format('select coalesce(jsonb_agg(to_jsonb(r) order by id),''[]''::jsonb) from public.%I r where user_id=$1',t) into items using u;
    rows := rows || jsonb_build_object(t,items);
  end loop;
  return jsonb_build_object('rows',rows,'revision',a.revision,'generation',a.generation,'timezone',a.timezone);
end $$;

-- Only fixed, schema-checked domain tables are writable. All ownership comes from auth.uid().
create function doer_private.put_row(t text, r jsonb, u uuid) returns void language plpgsql security invoker set search_path = '' as $$
declare cols text; updates text; unknown_columns text[];
begin
  if t not in ('pursuits','plays','moves','daily_statuses','blocks') then raise exception 'Unsupported entity table'; end if;
  if r->>'user_id' is distinct from u::text then raise exception 'Record ownership cannot be changed' using errcode='42501'; end if;
  select array_agg(k) into unknown_columns from jsonb_object_keys(r) k where not exists (
    select 1 from information_schema.columns c where c.table_schema='public' and c.table_name=t and c.column_name=k
  );
  if unknown_columns is not null then raise exception 'Unsupported columns'; end if;
  select string_agg(format('%I',column_name),',' order by ordinal_position),
    string_agg(format('%I=excluded.%I',column_name,column_name),',' order by ordinal_position) filter(where column_name not in ('id','user_id'))
    into cols,updates from information_schema.columns where table_schema='public' and table_name=t;
  execute format('insert into public.%1$I(%2$s) select %2$s from jsonb_populate_record(null::public.%1$I,$1) on conflict(user_id,id) do update set %3$s',t,cols,updates) using r;
end $$;

create function public.doer_commit(p_revision bigint,p_generation bigint,p_id uuid,p_request jsonb,p_status text,p_changes jsonb,p_conflict jsonb default null,p_resolve uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare u uuid := doer_private.require_user(); a public.account_settings; receipt doer_private.mutation_receipts; c jsonb; outcome jsonb;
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

create function public.doer_restore(p_id uuid,p_revision bigint,p_generation bigint,p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid:=doer_private.require_user(); a public.account_settings; receipt doer_private.mutation_receipts; t text; r jsonb; outcome jsonb;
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

create function public.doer_timezone(p_timezone text) returns void language plpgsql security definer set search_path = '' as $$
declare u uuid:=doer_private.require_user(); begin
  if not exists(select 1 from pg_catalog.pg_timezone_names where name=p_timezone) then raise exception 'Invalid timezone'; end if;
  update public.account_settings set timezone=p_timezone,revision=revision+1 where id=u;
end $$;

revoke all on function public.doer_snapshot(text), public.doer_commit(bigint,bigint,uuid,jsonb,text,jsonb,jsonb,uuid), public.doer_restore(uuid,bigint,bigint,jsonb), public.doer_timezone(text) from public,anon;
grant execute on function public.doer_snapshot(text), public.doer_commit(bigint,bigint,uuid,jsonb,text,jsonb,jsonb,uuid), public.doer_restore(uuid,bigint,bigint,jsonb), public.doer_timezone(text) to authenticated;

-- CDC includes tombstones and account generations. PowerSync credentials are provisioned separately.
create publication powersync for table public.pursuits, public.plays, public.moves, public.daily_statuses, public.blocks, public.account_settings, public.sync_conflicts;
