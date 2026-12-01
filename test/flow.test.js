import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import * as XLSX from 'xlsx';
import upload from '../api/upload.js';
import replyApi from '../api/reply.js';
import tickApi from '../api/tick.js';
import status from '../api/status.js';

// No ANTHROPIC_API_KEY in tests -> the regex fallback classifier is used.
const creators = [
  ['creator_id', 'name', 'email', 'niche', 'standard_fee', 'max_fee'],
  ['C001', 'Riya', 'riya@example.com', 'Skincare', 10000, 14000],
  ['C002', 'Arjun', 'arjun@example.com', 'Skincare', 5000, 6000],
  ['C003', 'Meera', 'meera@example.com', 'Skincare', 8000, 9000],
  ['C004', 'Kabir', 'kabir@example.com', 'Skincare', 7000, 8000],
  ['C005', 'Isha', 'isha@example.com', 'Skincare', 6000, 7000],
  ['C006', 'Dev', 'dev@example.com', 'Skincare', 6000, 7000],
];
const inv = (id, c, mgr = 'm@example.com') => [id, c, 'Glow Serum', '1 Reel', '2026-12-15', mgr];
const invHead = ['invite_id', 'creator_id', 'campaign', 'deliverables', 'post_deadline', 'manager_email'];

function xlsx(c, i, sheets = ['Creators', 'Invitations']) {
  const wb = XLSX.utils.book_new();
  if (sheets.includes('Creators')) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(c), 'Creators');
  if (sheets.includes('Invitations')) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([invHead, ...i]), 'Invitations');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function call(handler, method, { json, file, url = '/' } = {}) {
  let body = Buffer.alloc(0), headers = {};
  if (json) { body = Buffer.from(JSON.stringify(json)); headers['content-type'] = 'application/json'; }
  if (file) {
    const b = 'XBOUNDARY';
    body = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="a.xlsx"\r\nContent-Type: application/octet-stream\r\n\r\n`), file, Buffer.from(`\r\n--${b}--\r\n`)]);
    headers['content-type'] = `multipart/form-data; boundary=${b}`;
  }
  const req = Object.assign(Readable.from([body]), { method, headers, url });
  return new Promise((resolve) => {
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(s) { resolve({ code: this.statusCode, json: JSON.parse(s) }); } };
    handler(req, res);
  });
}
const up = (buf) => call(upload, 'POST', { file: buf });
const say = (r, id, body) => call(replyApi, 'POST', { json: { run_id: r, invite_id: id, body } }).then((x) => x.json);
const subjects = (o) => o.map((m) => m.subject);

test('full negotiation flow + summary', async () => {
  const { json: s } = await up(xlsx(creators, [
    inv('INV-001', 'C001'), inv('INV-002', 'C002'), inv('INV-003', 'C003'),
    inv('INV-004', 'C004'), inv('INV-005', 'C005'), inv('INV-006', 'C006'),
  ]));
  const r = s.run_id;
  assert.equal(s.outbox.length, 6);
  assert.ok(s.outbox.every((m) => /^\[INV-00\d\]/.test(m.subject)));

  assert.equal((await say(r, 'INV-001', 'Could you do 12k?')).status, 'CONFIRMED');           // within max
  assert.equal((await say(r, 'INV-002', 'I want 9000, my audience is huge')).action, 'counter'); // above max -> counter once
  assert.equal((await say(r, 'INV-002', 'No, 9000 or nothing')).status, 'DECLINED');          // still above -> no
  assert.equal((await say(r, 'INV-003', 'Yes, deal')).status, 'CONFIRMED');
  assert.equal((await say(r, 'INV-004', 'Yes but I need exclusivity for 6 months')).status, 'ESCALATED');
  assert.equal((await say(r, 'INV-005', 'hmm let me think')).action, 'clarify');
  assert.equal((await say(r, 'INV-005', 'not sure really')).status, 'DECLINED');              // unclear twice -> no
  assert.equal((await say(r, 'INV-006', "Please don't email me again")).status, 'DECLINED');

  const st = (await call(status, 'GET', { url: `/api/status?run_id=${r}` })).json;
  assert.ok(st.done);
  const summary = st.outbox.filter((m) => m.subject === 'Creator outreach summary');
  assert.equal(summary.length, 1);
  assert.equal(summary[0].body, [
    'INV-001 | CONFIRMED | 12000', 'INV-002 | DECLINED | -', 'INV-003 | CONFIRMED | 8000',
    'INV-004 | ESCALATED | -', 'INV-005 | DECLINED | -', 'INV-006 | DECLINED | -',
  ].join('\n'));
  assert.deepEqual(subjects(st.outbox).filter((x) => x.startsWith('ESCALATION')), ['ESCALATION [INV-004]']);
  // opted-out creator got only the original offer
  assert.equal(st.outbox.filter((m) => m.to === 'dev@example.com').length, 1);
  // fee never above max
  assert.ok(st.outbox.every((m) => !/\b9000\b/.test(m.body) || m.to !== 'arjun@example.com' || /most we can offer|\b6000\b/.test(m.body)));
});

test('reminder then no response, and replies after close are ignored', async () => {
  const r = (await up(xlsx(creators, [inv('INV-010', 'C001')]))).json.run_id;
  await call(tickApi, 'POST', { json: { run_id: r, force: true } });
  let st = (await call(status, 'GET', { url: `/api/status?run_id=${r}` })).json;
  assert.equal(st.invites[0].status, 'PENDING');
  assert.ok(subjects(st.outbox).includes('[INV-010] Reminder: Glow Serum'));
  await call(tickApi, 'POST', { json: { run_id: r, force: true } });
  st = (await call(status, 'GET', { url: `/api/status?run_id=${r}` })).json;
  assert.equal(st.invites[0].status, 'NO_RESPONSE');
  assert.equal(st.outbox.filter((m) => m.subject.includes('Reminder')).length, 1);
  const before = st.outbox.length;
  await say(r, 'INV-010', 'Yes!');
  st = (await call(status, 'GET', { url: `/api/status?run_id=${r}` })).json;
  assert.equal(st.invites[0].status, 'NO_RESPONSE');
  assert.equal(st.outbox.length, before);
  assert.match(st.outbox.at(-1).body, /INV-010 \| NO_RESPONSE \| -/);
});

test('invalid files are rejected and nothing goes to creators', async () => {
  const bad = [
    [xlsx(creators, [inv('INV-020', 'C999')]), /not on the Creators list/],
    [xlsx(creators, [inv('INV-021', 'C001', '')]), /manager email/],
    [xlsx([...creators.slice(0, 1), ['C001', 'Riya', '', 'x', 1000, 2000]], [inv('INV-022', 'C001')]), /no valid email/],
    [xlsx(creators, [], ['Creators']), /Missing sheet: "Invitations"/],
    [Buffer.from('not an excel file'), /not a readable Excel|No Excel|Missing sheet/],
  ];
  for (const [buf, re] of bad) {
    const { code, json } = await up(buf);
    assert.equal(code, 400);
    assert.match(json.errors.join(' '), re);
    assert.ok(json.outbox === undefined || json.outbox.every((m) => m.to === 'm@example.com' || !m.to.includes('riya')));
    assert.ok((json.outbox ?? []).every((m) => !/\[INV/.test(m.subject)));
  }
  assert.equal((await call(replyApi, 'POST', { json: { invite_id: 'INV-999', body: 'yes' } })).code, 404);
  assert.equal((await call(replyApi, 'POST', { json: { invite_id: 'INV-001' } })).code, 400);
});
