# Database migrations on Neon

This changes the tables of the Neon database to match the code on `main`, and
then checks them. A **migration** is one such change, kept as a file in
`drizzle/`. The first one, from step 1.3, makes the table `workspace_profiles`.

Run it after a pull request with a new migration is merged.
The first run was completed on December 29, 2026.

## Rules

- Do every step in order, in one Terminal window.
- Never put a connection string or a password into a chat, a file, an issue or a
  pull request.
- If a result differs from the one written here, stop and report it.

If you close the window part way, start again at step 1. Every step is safe to
repeat. None of them changes a password.

## Before you start

You need Docker Desktop running, your password manager with the entry
"Neon app_owner", Neon's console open, and a Terminal window in the
repository's folder.

### 1. Get the current code

```sh
git switch main && git pull --ff-only
```

Expected: `Already up to date.`, or a list of changed files with no error.

### 2. Install the packages

```sh
pnpm install --frozen-lockfile
```

Expected: it ends without an error.

### 3. Get the database tool

```sh
docker pull postgres:18
```

Expected: the last lines name `postgres:18`, with no error.

## Update the logins' rights

`src/server/db/roles.sql` changed in step 1.3: `app_owner`, the login that runs
migrations, needs one more right. Running the file again is safe.

### 4. Enter the direct connection string

Run this first. Copy the connection string only after the question appears, or
copying the command would replace it.

```sh
read -rs "DIRECT_URL?Paste the DIRECT connection string, then press Enter: " && export DIRECT_URL
```

Then, in Neon's console, open the project and click **Connect**. Choose the role
`neondb_owner`, switch **Connection pooling** off and copy the connection string.
Paste it after the question and press Enter.

Expected: nothing shows when you paste. If you pasted it at the normal prompt and
pressed Enter, it is now in your shell history: stop, and reset the password of
`neondb_owner` in Neon's console.

### 5. Check user and host

```sh
node -e 'const u = URL.parse(process.env.DIRECT_URL ?? ""); console.log(u ? u.username + " " + u.hostname : "not a connection string")'
```

Expected: `neondb_owner`, then an address that starts with `ep-`, ends with
`neon.tech` and has **no** `-pooler` in it.

### 6. Run roles.sql again

```sh
docker run --rm -i --env DIRECT_URL postgres:18 sh -c 'psql "$DIRECT_URL" --single-transaction --set ON_ERROR_STOP=1 --file -' < src/server/db/roles.sql
```

Expected, these eight lines:

```text
DO
ALTER ROLE
ALTER ROLE
ALTER ROLE
GRANT ROLE
CREATE SCHEMA
GRANT
DO
```

Two extra lines that contain `NOTICE` are fine, because the file has run here
before. Stop on any line that contains `WARNING` or `ERROR`. After an `ERROR`,
nothing was changed.

## Run the migration

### 7. Enter the password of `app_owner`

Run this first, then copy the password from your password manager.

```sh
read -rs "APP_OWNER_PASSWORD?Paste the app_owner password, then press Enter: " && export APP_OWNER_PASSWORD
```

Expected: nothing shows when you paste.

Then check that the paste worked. This prints only the length of the password,
not the password:

```sh
print "${#APP_OWNER_PASSWORD}"
```

Expected: `48`.

### 8. Make the connection string for `app_owner`

```sh
export MIGRATION_DATABASE_URL="$(node -e 'const u = URL.parse(process.env.DIRECT_URL ?? ""); if (u) { u.username = "app_owner"; u.password = process.env.APP_OWNER_PASSWORD; process.stdout.write(u.href); }')"
```

Expected: no output.

### 9. Check user and host

```sh
node -e 'const u = URL.parse(process.env.MIGRATION_DATABASE_URL ?? ""); console.log(u ? u.username + " " + u.hostname : "MIGRATION_DATABASE_URL is not set")'
```

Expected: `app_owner`, then the address from step 5, without `-pooler`. Go on
only if you see this.

### 10. Migrate

```sh
pnpm db:migrate
```

Expected: the last line is

```text
Migrations applied: the database is up to date.
```

Two warnings above it are fine: one that contains
`MODULE_TYPELESS_PACKAGE_JSON`, and a `SECURITY WARNING` about SSL modes. The
connection is still encrypted and the server is still checked.

If you see `Migration failed:`, nothing of the migration was applied. Report that
one line. `28P01` means that the password was wrong: run steps 7 and 8 again.
`42501` means that a right is missing: report it, and say what step 6 showed.
A code with no message after it, such as `ETIMEDOUT`, means that the database
could not be reached: check your network and run this step again.

## Check the table

These three commands only read. In the answers, `t` means yes.

### 11. The workspace rules are on, for the owner too

```sh
echo "select c.relrowsecurity, c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'app' and c.relname = 'workspace_profiles';" | docker run --rm -i --env DIRECT_URL postgres:18 sh -c 'psql "$DIRECT_URL"'
```

Expected: `t` in both columns (row-level security is enabled, and forced).

```text
 relrowsecurity | relforcerowsecurity
----------------+---------------------
 t              | t
(1 row)
```

### 12. There is exactly one rule

```sh
echo "select policyname, permissive, roles, cmd, qual, with_check from pg_policies where schemaname = 'app' and tablename = 'workspace_profiles';" | docker run --rm -i --env DIRECT_URL postgres:18 sh -c 'psql "$DIRECT_URL" --expanded'
```

Expected: one record only. `qual` says which rows can be read, `with_check` which
can be written, and both must be the same.

```text
-[ RECORD 1 ]-----------------------------------------------------------------------------
policyname | tenant_isolation
permissive | PERMISSIVE
roles      | {app_runtime}
cmd        | ALL
qual       | (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)
with_check | (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)
```

The number of dashes in the first line does not matter.

### 13. Who may do what

```sh
echo "select coalesce(r.rolname, 'PUBLIC') as who, string_agg(a.privilege_type, ', ' order by a.privilege_type) as may from pg_class c join pg_namespace n on n.oid = c.relnamespace cross join aclexplode(c.relacl) a left join pg_roles r on r.oid = a.grantee where n.nspname = 'app' and c.relname = 'workspace_profiles' and a.grantee <> c.relowner group by 1 order by 1;" | docker run --rm -i --env DIRECT_URL postgres:18 sh -c 'psql "$DIRECT_URL"'
```

Expected: these two rows and no other. In particular, no `TRUNCATE` and no
`PUBLIC`.

```text
       who       |              may
-----------------+--------------------------------
 app_maintenance | DELETE, INSERT, SELECT, UPDATE
 app_runtime     | DELETE, INSERT, SELECT, UPDATE
(2 rows)
```

## Finish

### 14. Forget the secrets

```sh
unset DIRECT_URL MIGRATION_DATABASE_URL APP_OWNER_PASSWORD
```

Expected: no output.

### 15. Empty the clipboard

```sh
pbcopy < /dev/null
```

Expected: no output. Then close the Terminal window. If you use a clipboard
history tool, delete the entries there too.

## Report the results

Send these, which hold no secrets: the last line of step 10 and the answers of
steps 11 to 13.

## For whoever writes the next migration

`app_owner` runs migrations, and row-level security is forced, so it applies to
`app_owner` too. No rule allows it any row. In a migration, an update or delete
of existing rows therefore changes **nothing, without an error**, and an insert
fails. Write such a change as a script of its own, not as a file in `drizzle/`,
and run it as `app_maintenance`, which sees every row. `pnpm db:migrate` does not
work as `app_maintenance`.

A migration that is on `main` never changes. A mistake is fixed with a new one.
