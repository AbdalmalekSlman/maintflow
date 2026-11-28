-- Review only. Run against a disposable database unless separately approved.
begin;
create schema maintflow_auth;
revoke all on schema maintflow_auth from public, anon, authenticated, service_role;
grant usage on schema maintflow_auth to supabase_auth_admin;

create function maintflow_auth.discard_auth_email(event jsonb)
returns jsonb
language sql
security invoker
set search_path = ''
as $$ select '{}'::jsonb $$;

revoke all on function maintflow_auth.discard_auth_email(jsonb)
from public, anon, authenticated, service_role;
grant execute on function maintflow_auth.discard_auth_email(jsonb) to supabase_auth_admin;
commit;
