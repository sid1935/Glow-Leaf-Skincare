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

import demoApi from '../api/demo.js';
import resolveApi from '../api/resolve.js';
import exportApi from '../api/export.js';
import historyApi from '../api/history.js';
import { heuristic } from '../lib/classify.js';

test('demo run covers every outcome, has stats, timeline and no hijack of latest', async () => {
  const before = (await up(xlsx(creators, [inv('INV-030', 'C001')]))).json.run_id;
  const d = (await call(demoApi, 'POST')).json;
  const by = Object.fromEntries(d.invites.map((i) => [i.invite_id, i]));
  assert.deepEqual(Object.values(by).map((i) => i.status), ['CONFIRMED', 'CONFIRMED', 'DECLINED', 'ESCALATED', 'DECLINED', 'DECLINED', 'NO_RESPONSE', 'ESCALATED']);
  assert.equal(by['DEMO-002'].fee, 6000);
  assert.ok(d.done && d.demo);
  assert.equal(d.stats.confirmed, 2);
  assert.equal(d.stats.saved_vs_max, (14000 - 10000) + 0);
  assert.ok(by['DEMO-003'].events.some((e) => /Countered once/.test(e.what) && e.why));
  assert.match(by['DEMO-008'].escalation.reason, /Hostile/);
  assert.equal(d.outbox.filter((m) => m.subject.startsWith('ESCALATION')).length, 2);
  // a later reply without run_id still goes to the real run, not the demo
  const r = (await call(replyApi, 'POST', { json: { invite_id: 'INV-030', body: 'yes deal' } })).json;
  assert.equal(r.run_id, before);
});

test('manager resolves an escalation once; export and history work', async () => {
  const r = (await up(xlsx(creators, [inv('INV-040', 'C002'), inv('INV-041', 'C003')]))).json.run_id;
  await say(r, 'INV-040', 'I need exclusivity');
  await say(r, 'INV-041', 'Yes, deal');
  const ok = await call(resolveApi, 'POST', { json: { run_id: r, invite_id: 'INV-040', decision: 'approve', note: 'ok for 3 months' } });
  assert.equal(ok.code, 200);
  assert.ok(ok.json.run.outbox.some((m) => m.to === 'arjun@example.com' && /approved/.test(m.body)));
  assert.equal((await call(resolveApi, 'POST', { json: { run_id: r, invite_id: 'INV-040', decision: 'decline' } })).code, 409);
  assert.equal((await call(resolveApi, 'POST', { json: { run_id: r, invite_id: 'INV-041', decision: 'approve' } })).code, 409);
  assert.equal((await call(resolveApi, 'POST', { json: { run_id: r, invite_id: 'INV-040', decision: 'maybe' } })).code, 409);

  let csv;
  await new Promise((resolve) => {
    const req = Object.assign(Readable.from([]), { method: 'GET', headers: {}, url: `/api/export?run_id=${r}` });
    exportApi(req, { setHeader() {}, end(s) { csv = s; resolve(); } });
  });
  assert.match(csv, /^invite_id,creator_id/);
  assert.match(csv, /INV-041,C003,Meera,meera@example.com,Glow Serum,CONFIRMED,8000,8000,9000,1000/);
  const h = (await call(historyApi, 'GET', { url: '/api/history?creator=C003' })).json;
  assert.ok(h.invites.some((x) => x.invite_id === 'INV-041' && x.status === 'CONFIRMED'));
  assert.ok((await call(historyApi, 'GET', { url: '/api/history' })).json.runs.length > 0);
});

test('hostile tone and Hinglish are understood by the fallback', () => {
  assert.equal(heuristic('this is a scam, my lawyer will call').intent, 'hostile');
  assert.equal(heuristic('haan theek hai').intent, 'accept');
  assert.equal(heuristic('nahi, mujhe interest nahi hai').intent, 'decline');
  assert.equal(heuristic('email mat bhejo please').intent, 'optout');
  assert.equal(heuristic('no other skincare brands for 3 months').intent, 'special_request');
});

test('Gmail delivery: real addresses sent from the Gmail account, reserved test domains skipped', async () => {
  const sent = [];
  globalThis.__mailTransport = { sendMail: async (o) => { if (/fail@/.test(o.to)) throw new Error('boom'); sent.push(o); } };
  process.env.GMAIL_USER = 'me@gmail.com'; process.env.EMAIL_FROM = 'Glowleaf Team <other@x.com>';
  try {
    const c = [creators[0], ['C100', 'Real', 'real.person@gmail.com', 'x', 1000, 2000], ['C101', 'Fake', 'fake@example.com', 'x', 1000, 2000], ['C102', 'Bad', 'fail@gmail.com', 'x', 1000, 2000]];
    const run = (await up(xlsx(c, [inv('INV-060', 'C100', 'boss@gmail.com'), inv('INV-061', 'C101', 'boss@gmail.com'), inv('INV-062', 'C102', 'boss@gmail.com')]))).json;
    assert.equal(run.errors.length, 0); // a failing send must not break the run
    assert.deepEqual(sent.map((o) => o.to), ['real.person@gmail.com']);
    assert.deepEqual(sent[0].from, { name: 'Glowleaf Team', address: 'me@gmail.com' });
    assert.match(sent[0].subject, /^\[INV-060\]/);
    const by = (to) => run.outbox.find((m) => m.to === to);
    assert.ok(by('real.person@gmail.com').sent);
    assert.match(by('fake@example.com').error, /reserved/);
    assert.match(by('fail@gmail.com').error, /send failed: boom/);
    assert.ok(!(await call(demoApi, 'POST')).json.outbox.some((m) => m.sent)); // demo never sends
  } finally {
    delete globalThis.__mailTransport; delete process.env.GMAIL_USER; delete process.env.EMAIL_FROM;
  }
});

import reportApi from '../api/report.js';

test('report email: goes to the typed address with the typed message; validated and capped', async () => {
  const sent = [];
  globalThis.__mailTransport = { sendMail: async (o) => { sent.push(o); } };
  process.env.GMAIL_USER = 'me@gmail.com';
  try {
    const r = (await up(xlsx(creators, [inv('INV-070', 'C001'), inv('INV-071', 'C002')]))).json.run_id;
    await say(r, 'INV-070', 'Yes, deal');
    const rep = (b) => call(reportApi, 'POST', { json: { run_id: r, ...b } });

    assert.equal((await rep({ to: 'not-an-email' })).code, 400);
    assert.equal((await rep({ to: 'a@gmail.com', subject: 'Creator outreach summary' })).code, 400);
    assert.equal((await rep({ to: 'a@gmail.com', subject: 'x'.repeat(121) })).code, 400);

    const ok = await rep({ to: 'boss@gmail.com', subject: 'Weekly update', message: 'Hi team, status below.' });
    assert.equal(ok.code, 200);
    assert.equal(ok.json.state, 'delivered');
    const mail = sent.find((o) => o.to === 'boss@gmail.com');
    assert.equal(mail.subject, 'Weekly update');
    assert.match(mail.text, /^Hi team, status below\./);
    assert.match(mail.text, /INV-070 \| CONFIRMED \| 10000\nINV-071 \| PENDING \| -/);
    assert.match(mail.text, /Confirmed 1 of 2/);
    // the real summary email is untouched by reports
    assert.equal(ok.json.run.outbox.filter((m) => m.subject === 'Creator outreach summary').length, 0);

    assert.equal((await rep({ to: 'fake@example.com' })).json.state, 'skipped: reserved test address');
    for (let n = 0; n < 5; n++) await rep({ to: 'boss@gmail.com' });
    assert.equal((await rep({ to: 'boss@gmail.com' })).code, 429);
    assert.equal((await call(reportApi, 'POST', { json: { run_id: 'nope', to: 'a@gmail.com' } })).code, 404);
  } finally {
    delete globalThis.__mailTransport; delete process.env.GMAIL_USER;
  }
});
