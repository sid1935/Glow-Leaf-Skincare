// Uploads the sample roster to a running platform as a real run, then plays the sample creators' replies.
// Usage: node scripts/run-sample.mjs https://glow-leaf-skincare.vercel.app
// Every address in the file is on the reserved .test domain, so no real email is sent.
import fs from 'node:fs';
import { REPLIES } from '../lib/sample.js';

const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const file = new URL('../sample-data/Glowleaf_Sample_Roster.xlsx', import.meta.url);
const post = async (path, init) => {
  const r = await fetch(base + path, init);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${path} -> ${r.status} ${JSON.stringify(body).slice(0, 200)}`);
  return body;
};

const fd = new FormData();
fd.append('file', new Blob([fs.readFileSync(file)]), 'Glowleaf_Sample_Roster.xlsx');
const run = await post('/api/upload', { method: 'POST', body: fd });
console.log(`uploaded: run ${run.run_id.slice(0, 8)}, ${run.invites.length} invitations, ${run.outbox.length} offers recorded`);

for (const [n, text] of REPLIES) {
  const id = `INV-${100 + n}`;
  const r = await post('/api/reply', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ run_id: run.run_id, invite_id: id, body: text }) });
  console.log(`${id}  "${text}"  ->  ${r.status}${r.fee ? ' at ' + r.fee : ''} (${r.action ?? r.note})${r.llm_error ? '  [fallback reader: ' + r.llm_error.slice(0, 40) + ']' : ''}`);
}
const s = await post(`/api/status?run_id=${run.run_id}`.replace('/api', '/api'), { method: 'GET' });
console.log('\nstatuses:', s.invites.map((i) => `${i.invite_id}:${i.status}${i.fee ? ':' + i.fee : ''}`).join('  '));
console.log('stats:', JSON.stringify({ confirmed: s.stats.confirmed, escalated: s.stats.escalated, pending: s.stats.pending, spend: s.stats.confirmed_spend }));
