import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";

const sql = postgres(process.env.MIGRATION_DATABASE_URL!, { max: 1, onnotice: () => {} });
afterAll(() => sql.end());

describe("SECURITY DEFINER functions", () => {
  it("are owned by a role that can read every public table their body reads", async () => {
    // A definer function runs with its owner's privileges; a missing SELECT only surfaces when the
    // plan keeps the subquery (see migration 176), so check the catalogue directly.
    const rows = await sql`
      with f as (
        select p.oid::regprocedure::text as fn, p.proowner::regrole::text as owner, p.prosrc
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where p.prosecdef and n.nspname in ('app', 'public')
      ), refs as (
        select fn, owner, (regexp_matches(prosrc, '(?:from|join)\\s+public\\.([a-z_][a-z0-9_]*)', 'gi'))[1] as tbl from f
      )
      select fn, owner, string_agg(distinct tbl, ',' order by tbl) as tables from refs
       where to_regclass('public.' || tbl) is not null
         and not has_table_privilege(owner, ('public.' || tbl)::regclass, 'SELECT')
       group by fn, owner order by fn
    `;
    expect(rows.map((r) => `${r.fn} (${r.owner}): ${r.tables}`)).toEqual([]);
  });
});
