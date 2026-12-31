-- The database roles (docs/specs/1.2.md). Safe to run again. No psql commands
-- and no passwords: docs/runbooks/database-roles.md sets those by hand. Run it
-- in one transaction, as a superuser, or as an admin with CREATEROLE and
-- BYPASSRLS that owns the database, such as Neon's neondb_owner.

-- app_owner owns the schemas app and auth and runs migrations. app_runtime is
-- the app. app_maintenance makes backups and backfills. app_auth is for sign-in
-- only (docs/specs/1.4.md).
do $$
declare
  role_name text;
begin
  foreach role_name in array
    array['app_owner', 'app_runtime', 'app_maintenance', 'app_auth']
  loop
    if not exists (select from pg_roles where rolname = role_name) then
      execute format('create role %I', role_name);
    end if;
  end loop;
end
$$;

-- Only app_maintenance skips row-level security. NOSUPERUSER is left out: only a
-- superuser may name it, and a new role is not one.
alter role app_owner with login nobypassrls;
alter role app_runtime with login nobypassrls;
alter role app_maintenance with login bypassrls;
alter role app_auth with login nobypassrls;

-- An admin that is not a superuser can give a schema only to a role that it can
-- switch to.
grant app_owner to current_user;
create schema if not exists app authorization app_owner;
create schema if not exists auth authorization app_owner;

-- Each table gets explicit grants and there are no default privileges, so a
-- forgotten grant is an error and not a leak.
grant usage on schema app to app_runtime, app_maintenance;
-- The tables of sign-in hold emails and session tokens, so only app_auth reaches
-- them, and it reaches nothing else.
grant usage on schema auth to app_auth;

-- A temporary table stays on a pooled connection, where the next tenant could
-- read it. And `pnpm db:migrate` runs create schema if not exists, which needs
-- CREATE on the database even when the schema is there: only app_owner gets it.
-- The name of the database differs per server.
do $$
begin
  execute format(
    'revoke temporary on database %I from public',
    current_database()
  );
  execute format(
    'grant create on database %I to app_owner',
    current_database()
  );
end
$$;
