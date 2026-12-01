import { neon } from '@neondatabase/serverless';
import { randomUUID } from 'node:crypto';

// Neon Postgres when DATABASE_URL is set (Vercel); in-memory otherwise (local/tests).
// shortcut: in-memory is per-process, only for local use; never rely on it on Vercel.
const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
const sql = url ? neon(url) : null;
const mem = (globalThis.__glowleafMem ??= new Map());
let ready;
const init = () => (ready ??= sql`create table if not exists kv (k text primary key, v jsonb not null)`);

export async function get(k) {
  if (!sql) { const v = mem.get(k); return v === undefined ? null : structuredClone(v); } // a copy, like a real database returns
  await init();
  const rows = await sql`select v from kv where k = ${k}`;
  return rows[0]?.v ?? null;
}

export async function set(k, v) {
  if (!sql) return void mem.set(k, structuredClone(v));
  await init();
  await sql`insert into kv (k, v) values (${k}, ${JSON.stringify(v)}::jsonb) on conflict (k) do update set v = excluded.v`;
}

// Values of every row whose key starts with `prefix`, newest key first.
export async function list(prefix, limit = 50) {
  if (!sql) return [...mem.keys()].filter((k) => k.startsWith(prefix)).sort().reverse().slice(0, limit).map((k) => structuredClone(mem.get(k)));
  await init();
  const rows = await sql`select v from kv where k like ${prefix + '%'} order by k desc limit ${limit}`;
  return rows.map((r) => r.v);
}

// A small mutual-exclusion lock kept in the same table, so concurrent requests change one run one at a time
// (without it, two replies that arrive together each save their own copy and one silently wins).
// A lock that is never released (crashed function) expires after `ttl`.
async function acquire(k, id, ttl) {
  const now = Date.now();
  if (!sql) {
    const cur = mem.get(k);
    if (cur && now - cur.t < ttl) return false;
    mem.set(k, { t: now, id });
    return true;
  }
  await init();
  const rows = await sql`insert into kv (k, v) values (${k}, ${JSON.stringify({ t: now, id })}::jsonb)
    on conflict (k) do update set v = excluded.v where (kv.v->>'t')::bigint < ${now - ttl} returning k`;
  return rows.length > 0;
}
async function release(k, id) {
  if (!sql) { if (mem.get(k)?.id === id) mem.delete(k); return; }
  await sql`delete from kv where k = ${k} and v->>'id' = ${id}`;
}
export async function withLock(key, fn, { ttl = 20000, wait = 30000 } = {}) {
  const k = 'lock:' + key, id = randomUUID(), deadline = Date.now() + wait;
  while (!(await acquire(k, id, ttl))) {
    if (Date.now() > deadline) throw new Error(`busy: could not get the lock for ${key}`);
    await new Promise((r) => setTimeout(r, 30 + Math.random() * 70));
  }
  try { return await fn(); } finally { await release(k, id).catch(() => {}); }
}
