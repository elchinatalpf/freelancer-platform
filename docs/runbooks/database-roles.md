# Database roles on Neon

This sets up the database logins on Neon and checks them. You do it once.

Completed on December 25, 2026, with the first three logins. The fourth,
`app_auth`, came with step 1.4: [the migration runbook](migrations.md) adds it.

| Login | Who uses it |
| --- | --- |
| `app_runtime` | The app. It cannot get past the rules that keep workspaces apart. |
| `app_owner` | Table changes (migrations), from step 1.3 on. |
| `app_maintenance` | Backups and backfills. It sees every workspace's rows. |
| `app_auth` | Sign-in. It reaches the tables of users and sessions, and nothing else. It gets its password in step 1.8. |

## Rules

- Do every step in order, in one Terminal window.
- Never put a connection string or a password into a chat, a file, an issue or a
  pull request.
- Never create these four logins in Neon's console. A login made there can see
  every workspace's rows.
- Never run `database-roles.test.ts` against Neon. It replaces passwords.
- If a result differs from the one written here, stop and report it.

If you close the window part way, start again at step 1. Every step is safe to
repeat, but steps 7 to 9 make new passwords: replace the saved ones too. Once
the app is connected to Neon, do not repeat those steps without giving the app
its new password.

## Before you start

You need Docker Desktop running, a password manager, Neon's console open, and a
Terminal window in the repository's folder.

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

## Set up the logins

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

### 5. Check what you pasted

```sh
node -e 'const u = URL.parse(process.env.DIRECT_URL ?? ""); console.log(u ? u.username + " " + u.hostname : "not a connection string")'
```

Expected: `neondb_owner`, then an address that starts with `ep-`, ends with
`neon.tech` and has **no** `-pooler` in it.

### 6. Create the logins

```sh
docker run --rm -i --env DIRECT_URL postgres:18 sh -c 'psql "$DIRECT_URL" --single-transaction --set ON_ERROR_STOP=1 --file -' < src/server/db/roles.sql
```

Expected, these eleven lines:

```text
DO
ALTER ROLE
ALTER ROLE
ALTER ROLE
ALTER ROLE
GRANT ROLE
CREATE SCHEMA
CREATE SCHEMA
GRANT
GRANT
DO
```

If you run it a second time, three extra lines that contain `NOTICE` are fine. Stop
on any line that contains `WARNING` or `ERROR`. After an `ERROR`, nothing was
changed.

## Set the passwords

One command per login. It makes a random password, gives it to the database and
copies it. It never shows it.

After `COPIED`, **save the password before you copy the next command**: copying
anything else replaces it. If you lose one, run its step again, which makes a new
password.

If a step does not end with `COPIED`, stop and report the step's number. The
password you saved before may no longer work. Do not copy the output anywhere,
because an error can repeat the new password.

### 7. `app_owner`

```sh
APP_OWNER_PASSWORD="$(openssl rand -hex 24)" && export APP_OWNER_PASSWORD && echo "alter role app_owner password '$APP_OWNER_PASSWORD';" | docker run --rm -i --env DIRECT_URL postgres:18 sh -c 'psql "$DIRECT_URL" --set ON_ERROR_STOP=1' && printf %s "$APP_OWNER_PASSWORD" | pbcopy && echo COPIED
```

Expected: `ALTER ROLE`, then `COPIED`. Paste into your password manager now, as
"Neon app_owner".

### 8. `app_runtime`

```sh
APP_RUNTIME_PASSWORD="$(openssl rand -hex 24)" && export APP_RUNTIME_PASSWORD && echo "alter role app_runtime password '$APP_RUNTIME_PASSWORD';" | docker run --rm -i --env DIRECT_URL postgres:18 sh -c 'psql "$DIRECT_URL" --set ON_ERROR_STOP=1' && printf %s "$APP_RUNTIME_PASSWORD" | pbcopy && echo COPIED
```

Expected: `ALTER ROLE`, then `COPIED`. Paste into your password manager now, as
"Neon app_runtime".

### 9. `app_maintenance`

```sh
APP_MAINTENANCE_PASSWORD="$(openssl rand -hex 24)" && export APP_MAINTENANCE_PASSWORD && echo "alter role app_maintenance password '$APP_MAINTENANCE_PASSWORD';" | docker run --rm -i --env DIRECT_URL postgres:18 sh -c 'psql "$DIRECT_URL" --set ON_ERROR_STOP=1' && printf %s "$APP_MAINTENANCE_PASSWORD" | pbcopy && echo COPIED
```

Expected: `ALTER ROLE`, then `COPIED`. Paste into your password manager now, as
"Neon app_maintenance".

## Check the logins

These four commands only read. In the answers, `t` means yes and `f` means no.

### 10. Which logins skip the workspace rules

```sh
echo "select rolname, rolsuper, rolbypassrls from pg_roles where rolname in ('app_owner', 'app_runtime', 'app_maintenance', 'app_auth') order by rolname;" | docker run --rm -i --env DIRECT_URL postgres:18 sh -c 'psql "$DIRECT_URL"'
```

Expected: only `app_maintenance` has a `t`, and only in the last column.

```text
     rolname     | rolsuper | rolbypassrls
-----------------+----------+--------------
 app_auth        | f        | f
 app_maintenance | f        | t
 app_owner       | f        | f
 app_runtime     | f        | f
```

### 11. `app_runtime` belongs to no other login

```sh
echo "select count(*) from pg_auth_members where member = 'app_runtime'::regrole;" | docker run --rm -i --env DIRECT_URL postgres:18 sh -c 'psql "$DIRECT_URL"'
```

Expected: `0`

### 12. `app_runtime` cannot make temporary tables

```sh
echo "select has_database_privilege('app_runtime', current_database(), 'TEMPORARY');" | docker run --rm -i --env DIRECT_URL postgres:18 sh -c 'psql "$DIRECT_URL"'
```

Expected: `f`

### 13. `app_runtime` can reach the app's tables area

```sh
echo "select has_schema_privilege('app_runtime', 'app', 'USAGE');" | docker run --rm -i --env DIRECT_URL postgres:18 sh -c 'psql "$DIRECT_URL"'
```

Expected: `t`

## Test on the direct connection

### 14. Point the tests at Neon, as `app_runtime`

```sh
export DATABASE_URL="$(node -e 'const u = URL.parse(process.env.DIRECT_URL ?? ""); if (u) { u.username = "app_runtime"; u.password = process.env.APP_RUNTIME_PASSWORD; process.stdout.write(u.href); }')"
```

Expected: no output.

### 15. Check where the tests will go

```sh
node -e 'const u = URL.parse(process.env.DATABASE_URL ?? ""); console.log(u ? u.username + " " + u.hostname : "DATABASE_URL is not set")'
```

Expected: `app_runtime`, then the Neon address from step 5, without `-pooler`. Go
on only if you see this. Without `DATABASE_URL`, the tests run on your own
computer's database and pass, which says nothing about Neon.

### 16. Run the tests

```sh
pnpm test:integration tests/integration/with-tenant.test.ts --testTimeout=30000
```

Expected: `Tests  12 passed (12)`. A `SECURITY WARNING` about SSL modes is fine:
the connection is still encrypted and the server is still checked.

## Test on the pooled connection

The app will use this one.

### 17. Enter the pooled connection string

As in step 4, run this first and copy the string after the question appears.

```sh
read -rs "POOLED_URL?Paste the POOLED connection string, then press Enter: " && export POOLED_URL
```

Then, in Neon's **Connect** window, switch **Connection pooling** on and copy the
string. Paste it after the question and press Enter.

Expected: nothing shows when you paste. If it went to the normal prompt and you
pressed Enter, do as step 4 says.

### 18. Point the tests at it, as `app_runtime`

```sh
export DATABASE_URL="$(node -e 'const u = URL.parse(process.env.POOLED_URL ?? ""); if (u) { u.username = "app_runtime"; u.password = process.env.APP_RUNTIME_PASSWORD; process.stdout.write(u.href); }')"
```

Expected: no output.

### 19. Check where the tests will go

```sh
node -e 'const u = URL.parse(process.env.DATABASE_URL ?? ""); console.log(u ? u.username + " " + u.hostname : "DATABASE_URL is not set")'
```

Expected: `app_runtime`, then a Neon address **with** `-pooler` in it.

### 20. Run the tests that work through the pooler

The other tests need one fixed connection, which the pooler does not promise.

```sh
pnpm test:integration tests/integration/with-tenant.test.ts -t ' (6|7|10|14|15|16):' --testTimeout=30000
```

Expected: `Tests  7 passed | 5 skipped (12)`

## Finish

### 21. Forget the secrets

```sh
unset DIRECT_URL POOLED_URL DATABASE_URL APP_OWNER_PASSWORD APP_RUNTIME_PASSWORD APP_MAINTENANCE_PASSWORD
```

Expected: no output.

### 22. Empty the clipboard

```sh
pbcopy < /dev/null
```

Expected: no output. Then close the Terminal window. If you use a clipboard
history tool, delete the entries there too.

## Report the results

Send these, which hold no secrets: the answers of steps 10 to 13 and the `Tests`
lines of steps 16 and 20. If a test fails, send only the names of the failed
tests and the first line of each error. The full output can contain the
connection string.
