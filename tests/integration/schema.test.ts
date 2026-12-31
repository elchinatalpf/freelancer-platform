// Is every table protected? A check reads Postgres's catalog, so a table added
// later cannot skip the rules: acceptance tests 33 and 34 of docs/specs/1.3.md
// and 64 of docs/specs/1.4.md. The controls make wrong objects as app_owner and
// roll them back.
//
// The tables of the schema auth are outside RLS (ADR 6), so for them the rule is
// about who holds privileges: the owner, and app_auth for the four statements.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool } from "@/server/db/pool";
import { databaseLogins } from "../setup/database";

// The policy's expression, as written and as Postgres prints it.
const OWN_TENANT =
  "tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid";
const PRINTED =
  "(tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)";

// Indexes that are unique across tenants on purpose. The step that adds the
// public slug puts its index here.
const UNIQUE_ACROSS_TENANTS: string[] = [];

// The tables of the app. Drizzle's own table of applied migrations is not one.
const TABLES = `
  select oid, 'app.' || relname as object, relrowsecurity, relforcerowsecurity
  from pg_class
  where relnamespace = 'app'::regnamespace and relkind in ('r', 'p', 'f')
    and relname <> '__drizzle_migrations'`;

// $1 is PRINTED, $2 is UNIQUE_ACROSS_TENANTS. Each row is one broken rule.
const CHECK = `
  with tables as (${TABLES}),
  -- Every grant on a table of app, those on single columns included.
  grants as (
    select c.relname, acl.grantee, acl.privilege_type
    from pg_class c
    cross join lateral (
      select c.relacl as list
      union all
      select attacl from pg_attribute where attrelid = c.oid
    ) as lists
    cross join lateral aclexplode(lists.list) as acl
    where c.relnamespace = 'app'::regnamespace and c.relkind in ('r', 'p', 'f')
  ),
  -- Every grant in auth to someone else than the owner, columns included.
  auth_grants as (
    select c.relname, acl.grantee, acl.privilege_type
    from pg_class c
    cross join lateral (
      select c.relacl as list
      union all
      select attacl from pg_attribute where attrelid = c.oid
    ) as lists
    cross join lateral aclexplode(lists.list) as acl
    where c.relnamespace = 'auth'::regnamespace
      and c.relkind in ('r', 'p', 'f', 'v', 'm')
      and acl.grantee <> c.relowner
  ),
  -- What is not Postgres's own. It keeps the prefix pg_ for itself.
  schemas as (
    select oid, nspname from pg_namespace
    where nspname !~ '^pg_' and nspname <> 'information_schema'
  )

  select object, 'tenant_id' as rule from tables t
  where not exists (
    select from pg_attribute
    where attrelid = t.oid and attname = 'tenant_id' and not attisdropped
      and atttypid = 'uuid'::regtype and attnotnull
  )

  union all
  select object, 'row-level security' from tables
  where not (relrowsecurity and relforcerowsecurity)

  union all
  -- coalesce: with no policy, or no expression in one place, it is null.
  select object, 'policy' from tables t
  where not coalesce((
    select count(*) = 1 and bool_and(
      polpermissive and polcmd = '*'
      and polroles = array['app_runtime'::regrole::oid]
      and pg_get_expr(polqual, polrelid) = $1
      and pg_get_expr(polwithcheck, polrelid) = $1
    )
    from pg_policy where polrelid = t.oid
  ), false)

  union all
  select t.object || '.' || k.conname, 'foreign key' from tables t
  join pg_constraint k on k.conrelid = t.oid and k.contype = 'f'
  join pg_class target on target.oid = k.confrelid
  where target.relnamespace = 'app'::regnamespace and not exists (
    select from generate_subscripts(k.conkey, 1) as i
    join pg_attribute own
      on own.attrelid = k.conrelid and own.attnum = k.conkey[i]
    join pg_attribute other
      on other.attrelid = k.confrelid and other.attnum = k.confkey[i]
    where own.attname = 'tenant_id' and other.attname = 'tenant_id'
  )

  union all
  -- Only the first indnkeyatts columns are keys; INCLUDE columns follow them.
  -- An exclusion constraint must also compare tenant_id with =. With <>, it
  -- refuses a row because of what another tenant has.
  select 'app.' || i.relname, 'unique or exclusion' from tables t
  join pg_index x on x.indrelid = t.oid
  join pg_class i on i.oid = x.indexrelid
  where (x.indisunique or x.indisexclusion)
    and 'app.' || i.relname <> all($2::text[])
    and not exists (
      select from unnest(x.indkey) with ordinality as key(attnum, position)
      join pg_attribute a on a.attrelid = t.oid and a.attnum = key.attnum
      where key.position <= x.indnkeyatts and a.attname = 'tenant_id'
        and (not x.indisexclusion or exists (
          select from pg_constraint e
          where e.conindid = x.indexrelid
            and e.conexclop[key.position::int] = '=(uuid,uuid)'::regoperator
        ))
    )

  union all
  select distinct 'app.' || relname, 'privileges' from grants
  where grantee = 0  -- PUBLIC
    or case
      when relname <> '__drizzle_migrations' then
        grantee in ('app_runtime'::regrole, 'app_maintenance'::regrole)
        and privilege_type not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
      else
        grantee = 'app_runtime'::regrole
        or (grantee = 'app_maintenance'::regrole and privilege_type <> 'SELECT')
    end

  union all
  select distinct 'auth.' || relname, 'privileges' from auth_grants
  where grantee <> 'app_auth'::regrole
    or privilege_type not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')

  union all
  select 'auth.' || relname, 'view' from pg_class
  where relnamespace = 'auth'::regnamespace and relkind in ('v', 'm')

  union all
  select 'app.' || c.relname, 'security_invoker' from pg_class c
  where c.relnamespace = 'app'::regnamespace and c.relkind = 'v'
    and not exists (
      select from pg_options_to_table(c.reloptions)
      where option_name = 'security_invoker' and option_value::boolean
    )

  union all
  select 'app.' || relname, 'materialized view' from pg_class
  where relnamespace = 'app'::regnamespace and relkind = 'm'

  union all
  select s.nspname || '.' || p.proname, 'security definer' from pg_proc p
  join schemas s on s.oid = p.pronamespace
  where p.prosecdef

  union all
  -- role_test holds the tables of database-roles.test.ts.
  select s.nspname || '.' || c.relname, 'outside app and auth' from pg_class c
  join schemas s on s.oid = c.relnamespace
  where s.nspname not in ('app', 'auth', 'role_test')
    and c.relkind in ('r', 'p', 'f', 'v', 'm')

  order by object, rule`;

const pool = createPool(databaseLogins().app_owner, { max: 1 });
// One connection, so that a control's begin, check and rollback are one
// transaction. Typed through a function, because pool.connect is overloaded.
const connect = () => pool.connect();
let client: Awaited<ReturnType<typeof connect>>;

beforeAll(async () => {
  client = await connect();
});

afterAll(async () => {
  client.release();
  await pool.end();
});

async function check() {
  const { rows } = await client.query<{ object: string; rule: string }>(CHECK, [
    PRINTED,
    UNIQUE_ACROSS_TENANTS,
  ]);
  return rows.map(({ object, rule }) => `${object}: ${rule}`);
}

// What the check reports after these statements, which are then rolled back.
async function checkAfter(statements: string) {
  await client.query("begin");
  try {
    await client.query(statements);
    return await check();
  } finally {
    await client.query("rollback");
  }
}

// A table that keeps every rule. Each control breaks one thing about it.
function table(name: string) {
  return `
    create table app.${name} (
      tenant_id uuid not null,
      id int not null,
      primary key (tenant_id, id)
    );
    alter table app.${name} enable row level security;
    alter table app.${name} force row level security;
    create policy own_tenant on app.${name} to app_runtime
      using (${OWN_TENANT}) with check (${OWN_TENANT});
    grant select, insert, update, delete on app.${name}
      to app_runtime, app_maintenance;`;
}

// The same table, with its policy replaced.
function withPolicy(definition: string) {
  return `${table("control")}
    drop policy own_tenant on app.control;
    create policy own_tenant on app.control ${definition};`;
}

const both = `using (${OWN_TENANT}) with check (${OWN_TENANT})`;

// What is wrong, the statements, and what the check must say.
const CONTROLS: [string, string, string[]][] = [
  [
    "nothing: a correct table, a foreign key to it and a view",
    `${table("control")} ${table("child")}
    alter table app.child
      add foreign key (tenant_id, id) references app.control,
      add unique (id, tenant_id),
      add exclude using btree (tenant_id with =, id with =);
    create view app.control_view with (security_invoker = true)
      as select * from app.control;`,
    [],
  ],
  [
    "tenant_id may be null",
    `create table app.control (tenant_id uuid, id int);
    alter table app.control enable row level security;
    alter table app.control force row level security;
    create policy own_tenant on app.control to app_runtime ${both};`,
    ["app.control: tenant_id"],
  ],
  [
    // Text cannot be compared with a uuid, so the policy differs too.
    "tenant_id is not a uuid",
    `create table app.control (tenant_id text not null);
    alter table app.control enable row level security;
    alter table app.control force row level security;
    create policy own_tenant on app.control to app_runtime
      using (tenant_id = current_setting('app.tenant_id', true));`,
    ["app.control: policy", "app.control: tenant_id"],
  ],
  [
    "row-level security is off",
    `${table("control")} alter table app.control disable row level security;`,
    ["app.control: row-level security"],
  ],
  [
    "FORCE is missing",
    `${table("control")} alter table app.control no force row level security;`,
    ["app.control: row-level security"],
  ],
  [
    "a partitioned table without FORCE",
    `create table app.control (tenant_id uuid not null)
      partition by hash (tenant_id);
    alter table app.control enable row level security;
    create policy own_tenant on app.control to app_runtime ${both};`,
    ["app.control: row-level security"],
  ],
  [
    "there is no policy",
    `${table("control")} drop policy own_tenant on app.control;`,
    ["app.control: policy"],
  ],
  [
    "a second policy shows every row",
    `${table("control")}
    create policy every_row on app.control using (true);`,
    ["app.control: policy"],
  ],
  [
    "the policy reads every row",
    withPolicy(`to app_runtime using (true) with check (${OWN_TENANT})`),
    ["app.control: policy"],
  ],
  [
    "the policy writes any row",
    withPolicy(`to app_runtime using (${OWN_TENANT}) with check (true)`),
    ["app.control: policy"],
  ],
  [
    "the policy has no WITH CHECK",
    withPolicy(`to app_runtime using (${OWN_TENANT})`),
    ["app.control: policy"],
  ],
  [
    "the policy is for everyone",
    withPolicy(`to public ${both}`),
    ["app.control: policy"],
  ],
  [
    "the policy is for a second role too",
    withPolicy(`to app_runtime, app_maintenance ${both}`),
    ["app.control: policy"],
  ],
  [
    "the policy is restrictive",
    withPolicy(`as restrictive to app_runtime ${both}`),
    ["app.control: policy"],
  ],
  [
    "the policy is for updates only",
    withPolicy(`for update to app_runtime ${both}`),
    ["app.control: policy"],
  ],
  [
    "a foreign key pairs tenant_id with another column",
    `${table("control")} ${table("child")}
    alter table app.child add column other uuid;
    alter table app.child
      add constraint crossing foreign key (other, id) references app.control;`,
    ["app.child.crossing: foreign key"],
  ],
  [
    // Both sides name tenant_id, but not at the same position.
    "a foreign key pairs another column with tenant_id",
    `${table("control")} ${table("child")}
    alter table app.control add column other uuid, add unique (tenant_id, other);
    alter table app.child add column other uuid;
    alter table app.child
      add constraint crossing foreign key (tenant_id, other)
      references app.control (other, tenant_id);`,
    ["app.child.crossing: foreign key"],
  ],
  [
    "a unique index lacks tenant_id",
    `${table("control")}
    create unique index control_id on app.control (id);`,
    ["app.control_id: unique or exclusion"],
  ],
  [
    "tenant_id is only an INCLUDE column",
    `${table("control")}
    create unique index control_id on app.control (id) include (tenant_id);`,
    ["app.control_id: unique or exclusion"],
  ],
  [
    "the primary key lacks tenant_id",
    `${table("control")}
    alter table app.control drop constraint control_pkey;
    alter table app.control add primary key (id);`,
    ["app.control_pkey: unique or exclusion"],
  ],
  [
    "an exclusion constraint lacks tenant_id",
    `${table("control")}
    alter table app.control
      add constraint control_apart exclude using btree (id with =);`,
    ["app.control_apart: unique or exclusion"],
  ],
  [
    // It refuses a row because another tenant has the id. btree_gist gives gist
    // the <> for uuid, and goes away with the rollback.
    "an exclusion constraint compares tenant_id with <>",
    `create extension if not exists btree_gist;
    ${table("control")}
    alter table app.control
      add constraint control_across
      exclude using gist (tenant_id with <>, id with =);`,
    ["app.control_across: unique or exclusion"],
  ],
  [
    "app_runtime may truncate",
    `${table("control")} grant truncate on app.control to app_runtime;`,
    ["app.control: privileges"],
  ],
  [
    "app_maintenance may add triggers",
    `${table("control")} grant trigger on app.control to app_maintenance;`,
    ["app.control: privileges"],
  ],
  [
    "PUBLIC may read",
    `${table("control")} grant select on app.control to public;`,
    ["app.control: privileges"],
  ],
  [
    "app_runtime may reference a column",
    `${table("control")} grant references (id) on app.control to app_runtime;`,
    ["app.control: privileges"],
  ],
  [
    "PUBLIC may read a column",
    `${table("control")} grant select (id) on app.control to public;`,
    ["app.control: privileges"],
  ],
  [
    "app_runtime may read the applied migrations",
    "grant select on app.__drizzle_migrations to app_runtime",
    ["app.__drizzle_migrations: privileges"],
  ],
  [
    "PUBLIC may read a column of the applied migrations",
    "grant select (hash) on app.__drizzle_migrations to public",
    ["app.__drizzle_migrations: privileges"],
  ],
  [
    "app_maintenance may change the applied migrations",
    "grant insert on app.__drizzle_migrations to app_maintenance",
    ["app.__drizzle_migrations: privileges"],
  ],
  [
    "nothing: app_maintenance may read the applied migrations",
    "grant select on app.__drizzle_migrations to app_maintenance",
    [],
  ],
  [
    "a view runs with its owner's rights",
    `${table("control")}
    create view app.control_view as select * from app.control;`,
    ["app.control_view: security_invoker"],
  ],
  [
    "a view has security_invoker turned off",
    `${table("control")}
    create view app.control_view with (security_invoker = false)
      as select * from app.control;`,
    ["app.control_view: security_invoker"],
  ],
  [
    "a materialized view",
    `${table("control")}
    create materialized view app.control_copy as select * from app.control;`,
    ["app.control_copy: materialized view"],
  ],
  [
    "a SECURITY DEFINER function",
    `create function app.control() returns int
      language sql security definer as 'select 1';`,
    ["app.control: security definer"],
  ],
  [
    "a table outside app",
    `create schema elsewhere; create table elsewhere.control (id int);`,
    ["elsewhere.control: outside app and auth"],
  ],
  [
    "a view outside app",
    `create schema elsewhere; create view elsewhere.control as select 1 as id;`,
    ["elsewhere.control: outside app and auth"],
  ],
  [
    "nothing: a table of auth that app_auth may use",
    `create table auth.control (id int);
    grant select, insert, update, delete on auth.control to app_auth;`,
    [],
  ],
  [
    "app_runtime may read a table of auth",
    "grant select on auth.session to app_runtime",
    ["auth.session: privileges"],
  ],
  [
    "app_maintenance may read a table of auth",
    "grant select on auth.session to app_maintenance",
    ["auth.session: privileges"],
  ],
  [
    "PUBLIC may read a table of auth",
    "grant select on auth.user to public",
    ["auth.user: privileges"],
  ],
  [
    "app_runtime may read a column of auth",
    "grant select (token) on auth.session to app_runtime",
    ["auth.session: privileges"],
  ],
  [
    "app_auth may truncate",
    "grant truncate on auth.session to app_auth",
    ["auth.session: privileges"],
  ],
  [
    "app_auth may reference a column",
    "grant references (id) on auth.user to app_auth",
    ["auth.user: privileges"],
  ],
  [
    "a view in auth",
    "create view auth.control as select id from auth.user",
    ["auth.control: view"],
  ],
];

describe("the schema", () => {
  it("33: every object in the migrated database keeps the rules", async () => {
    expect(await check()).toEqual([]);
    const { rows } = await client.query<{ object: string }>(TABLES);
    expect(rows.map((row) => row.object)).toContain("app.workspace_profiles");
  });

  it("64: app_auth holds select, insert, update and delete on each table of auth", async () => {
    const { rows } = await client.query<{ table: string; may: string[] }>(`
      select c.relname as table,
        array_agg(a.privilege_type order by a.privilege_type) as may
      from pg_class c
      cross join lateral aclexplode(c.relacl) as a
      where c.relnamespace = 'auth'::regnamespace and c.relkind = 'r'
        and a.grantee = 'app_auth'::regrole
      group by 1 order by 1`);

    const may = ["DELETE", "INSERT", "SELECT", "UPDATE"];
    expect(rows).toEqual(
      [
        "account",
        "invitation",
        "member",
        "organization",
        "session",
        "user",
        "verification",
      ].map((table) => ({ table, may })),
    );
  });

  it.each(CONTROLS)("34: control, %s", async (_, statements, expected) => {
    expect(await checkAfter(statements)).toEqual(expected);
  });
});
