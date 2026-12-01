// Applies db/*.sql in order, once each. Runs on every Render deploy (preDeploy).
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL is not set'); process.exit(1); }

const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'db');
const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
await client.connect();
await client.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
const done = new Set((await client.query('select name from schema_migrations')).rows.map(r => r.name));

for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
  if (done.has(f)) continue;
  const sql = fs.readFileSync(path.join(dir, f), 'utf8');
  console.log('applying', f);
  await client.query('begin');
  try {
    await client.query(sql);
    await client.query('insert into schema_migrations (name) values ($1)', [f]);
    await client.query('commit');
  } catch (e) { await client.query('rollback'); console.error(f, e.message); process.exit(1); }
}

// Seed the first owners from OWNER_EMAILS (comma separated) so someone can sign in.
const owners = (process.env.OWNER_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
for (const e of owners) {
  await client.query(`insert into members (email, role, invited_by) values ($1, 'owner', 'setup') on conflict (email) do nothing`, [e]);
}
await client.end();
console.log('migrations done');
