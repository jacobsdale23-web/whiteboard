// Additive: stores each run of the twice-weekly QuickBooks check (shown on /qb-check). Safe to re-run.
// The first run also creates it if this wasn't run. Run: node --env-file=.env.local scripts/add-qb-sync-runs.mjs
import pg from "pg";

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
await client.query(`create table if not exists qb_sync_runs (
  id text primary key,
  started_at timestamp not null default now(),
  finished_at timestamp,
  trigger text not null,
  dry_run boolean not null default false,
  ok boolean not null default false,
  report jsonb
)`);
await client.query("create index if not exists qb_sync_runs_started_idx on qb_sync_runs (started_at desc)");
const n = await client.query("select count(*)::int n from qb_sync_runs");
console.log("qb_sync_runs ready; rows:", n.rows[0].n);
await client.end();
