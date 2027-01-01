-- Apply as the Toolkit's private Postgres role. No provider-managed schemas are required.
begin;
create table if not exists public.pro_users (
 id uuid primary key default gen_random_uuid(),
 email text unique not null check (email = lower(trim(email))),
 created_at timestamptz not null default now()
);

create table if not exists public.pro_entitlements (
 source text not null check(source in ('stripe','substack_verified','owner_comp')),
 source_id text not null, email text not null check(email=lower(trim(email))),
 status text not null check(status in ('active','inactive')), expires_at timestamptz not null,
 evidence jsonb not null, updated_at timestamptz not null default now(),
 primary key(source,source_id)
);
create index if not exists pro_entitlement_email on public.pro_entitlements(email);
create table if not exists public.pro_usage (user_id uuid not null references public.pro_users(id) on delete cascade, day date not null, request_id uuid not null, result jsonb not null, primary key(user_id,day));
create table if not exists public.pro_rate_limits (key text primary key, window_start timestamptz not null, hits int not null);
create table if not exists public.pro_stripe_events (event_id text primary key, processed_at timestamptz not null default now());
create or replace function public.pro_rate_limit(p_key text,p_limit int,p_seconds int) returns boolean
language plpgsql security invoker set search_path=public, pg_temp as $$
declare v_hits int;
begin
 insert into pro_rate_limits(key,window_start,hits) values(p_key,now(),1)
 on conflict(key) do update set hits=case when pro_rate_limits.window_start<=now()-make_interval(secs=>p_seconds) then 1 else pro_rate_limits.hits+1 end,
 window_start=case when pro_rate_limits.window_start<=now()-make_interval(secs=>p_seconds) then now() else pro_rate_limits.window_start end returning hits into v_hits;
 return v_hits<=p_limit;
end $$;
-- Generate before calling: a failed solver never consumes quota. First completed
-- concurrent request wins. Return the stored response for a repeated request ID.
create or replace function public.pro_save_free(p_user uuid,p_request uuid,p_result jsonb) returns jsonb
language plpgsql security invoker set search_path=public, pg_temp as $$
declare v_day date := (now() at time zone 'America/Los_Angeles')::date; v_row pro_usage;
begin
 insert into pro_usage(user_id,day,request_id,result) values(p_user,v_day,p_request,p_result) on conflict do nothing;
 select * into v_row from pro_usage where user_id=p_user and day=v_day;
 if v_row.request_id<>p_request then return jsonb_build_object('allowed',false); end if;
 return jsonb_build_object('allowed',true,'result',v_row.result);
end $$;
-- Canonical Stripe state is fetched on each delivery. Serialize reconciliation in
-- the caller using a short database lease; idempotent event recording is atomic.
create table if not exists public.pro_sync_lease (id int primary key check(id=1), token uuid not null, expires_at timestamptz not null);
create or replace function public.pro_lease(p_token uuid) returns boolean language plpgsql security invoker set search_path=public, pg_temp as $$
declare n int; begin
 insert into pro_sync_lease values(1,p_token,now()+interval '90 seconds') on conflict(id) do update set token=excluded.token,expires_at=excluded.expires_at where pro_sync_lease.expires_at<now();
 get diagnostics n=row_count; return n=1;
end $$;
-- Atomic server-only idempotent entitlement upsert.
create or replace function public.pro_set_entitlement(p_grant jsonb) returns void
language sql security invoker set search_path=public, pg_temp as $$
 insert into pro_entitlements(source,source_id,email,status,expires_at,evidence)
 values(p_grant->>'source',p_grant->>'source_id',p_grant->>'email',p_grant->>'status',(p_grant->>'expires_at')::timestamptz,p_grant->'evidence')
 on conflict(source,source_id) do update set email=excluded.email,status=excluded.status,expires_at=excluded.expires_at,evidence=excluded.evidence,updated_at=now();
$$;


create table if not exists public.dfs_runner_lease (
 id boolean primary key default true check(id),
 owner uuid not null,
 expires_at timestamptz not null
);
create or replace function public.dfs_acquire_runner(p_owner uuid) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
declare changed int;
begin
 insert into public.dfs_runner_lease(id,owner,expires_at) values(true,p_owner,now()+interval '12 minutes')
 on conflict(id) do update set owner=excluded.owner,expires_at=excluded.expires_at
 where dfs_runner_lease.expires_at < now();
 get diagnostics changed=row_count;
 return changed=1;
end; $$;
create or replace function public.dfs_release_runner(p_owner uuid) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
declare changed int;
begin
 delete from public.dfs_runner_lease where id=true and owner=p_owner;
 get diagnostics changed=row_count;
 return changed=1;
end; $$;

revoke all on public.pro_users, public.pro_entitlements, public.pro_usage, public.pro_rate_limits, public.pro_stripe_events, public.pro_sync_lease, public.dfs_runner_lease from public;
revoke all on function public.pro_rate_limit(text,int,int), public.pro_save_free(uuid,uuid,jsonb), public.pro_lease(uuid), public.pro_set_entitlement(jsonb), public.dfs_acquire_runner(uuid), public.dfs_release_runner(uuid) from public;

commit;
