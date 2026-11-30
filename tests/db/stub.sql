-- Supabase-like stubs for a local, throwaway Postgres (synthetic data only).
-- Mirrors what Finanzas P0 set up: roles, auth.uid(), private.owner, private.is_owner().
create role anon nologin; create role authenticated nologin;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
grant usage on schema public to anon, authenticated;
create schema private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;
create table private.owner (user_id uuid primary key references auth.users(id), singleton boolean not null default true unique check (singleton));
revoke all on private.owner from public, anon, authenticated;
create function private.is_owner() returns boolean language sql stable security definer set search_path = ''
  as $$ select exists (select 1 from private.owner o where o.user_id = (select auth.uid())); $$;
revoke all on function private.is_owner() from public, anon;
grant execute on function private.is_owner() to authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon;
