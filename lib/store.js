import { neon } from '@neondatabase/serverless';

// Neon Postgres when DATABASE_URL is set (Vercel); in-memory otherwise (local/tests).
// shortcut: in-memory is per-process, only for local use; never rely on it on Vercel.
const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
const sql = url ? neon(url) : null;
const mem = (globalThis.__glowleafMem ??= new Map());
let ready;
const init = () => (ready ??= sql`create table if not exists kv (k text primary key, v jsonb not null)`);

export async function get(k) {
  if (!sql) return mem.get(k) ?? null;
  await init();
  const rows = await sql`select v from kv where k = ${k}`;
  return rows[0]?.v ?? null;
}

export async function set(k, v) {
  if (!sql) return void mem.set(k, structuredClone(v));
  await init();
  await sql`insert into kv (k, v) values (${k}, ${JSON.stringify(v)}::jsonb) on conflict (k) do update set v = excluded.v`;
}
