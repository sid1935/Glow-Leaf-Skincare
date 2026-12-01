import { get } from '../lib/store.js';
import { send } from '../lib/http.js';

// Is the app up, and how far away is its database? (Handy for an uptime monitor.)
export default async (req, res) => {
  const out = { ok: true, region: process.env.VERCEL_REGION ?? null };
  try {
    await get('health:ping'); // first call may create the table
    const t = Date.now();
    await get('health:ping');
    out.db_round_trip_ms = Date.now() - t;
  } catch (e) { out.ok = false; out.error = String(e?.message ?? e).slice(0, 120); }
  send(res, out.ok ? 200 : 503, out);
};
