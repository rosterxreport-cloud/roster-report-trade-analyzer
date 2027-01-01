begin;
create table if not exists public.pro_sign_in_links (
 token_hash text primary key,
 browser_hash text not null,
 email text not null,
 expires_at timestamptz not null
);
create index if not exists pro_sign_in_links_expiry on public.pro_sign_in_links(expires_at);
create table if not exists public.pro_sessions (
 token_hash text primary key,
 user_id uuid not null references public.pro_users(id) on delete cascade,
 expires_at timestamptz not null
);
create index if not exists pro_sessions_expiry on public.pro_sessions(expires_at);
revoke all on public.pro_sign_in_links, public.pro_sessions from public;
commit;
