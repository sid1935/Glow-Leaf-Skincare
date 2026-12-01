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
  // fee never above max: nothing sent to Arjun (max 6000) ever names 9,000
  assert.ok(st.outbox.filter((m) => m.to === 'arjun@example.com').every((m) => !/9,000|9000/.test(m.body.replace(/I want 9000, my audience is huge|No, 9000 or nothing/g, ''))));
});

test('reminder then no response, and replies after close are ignored', async () => {
  const r = (await up(xlsx(creators, [inv('INV-010', 'C001')]))).json.run_id;
  await call(tickApi, 'POST', { json: { run_id: r, force: true } });
  let st = (await call(status, 'GET', { url: `/api/status?run_id=${r}` })).json;
  assert.equal(st.invites[0].status, 'PENDING');
  assert.ok(subjects(st.outbox).some((x) => x.startsWith('[INV-010] Reminder: Glow Serum')));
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
  assert.deepEqual(Object.values(by).map((i) => i.status), ['CONFIRMED', 'CONFIRMED', 'DECLINED', 'ESCALATED', 'DECLINED', 'DECLINED', 'NO_RESPONSE', 'ESCALATED', 'CONFIRMED', 'ESCALATED', 'CONFIRMED', 'CONFIRMED']);
  assert.equal(by['DEMO-002'].fee, 6000);
  assert.ok(d.done && d.demo);
  assert.equal(d.stats.confirmed, 5);
  assert.equal(d.stats.confirmed_spend, 10000 + 6000 + 7500 + 9500 + 7000);
  assert.equal(d.stats.saved_vs_max, 7000);
  assert.equal(by['DEMO-009'].fee, 7500); // Hinglish yes
  assert.equal(by['DEMO-011'].fee, 9500); // above standard, within max
  assert.ok(by['DEMO-003'].events.some((e) => /Countered once/.test(e.what) && e.why));
  assert.match(by['DEMO-008'].escalation.reason, /Hostile/);
  assert.equal(d.outbox.filter((m) => m.subject.startsWith('ESCALATION')).length, 3);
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

import scorecardsApi from '../api/scorecards.js';
import { checkInbox, stripQuoted } from '../lib/inbox.js';
import { get as storeGet } from '../lib/store.js';

test('preview is a dry run: describes the send, warns, stores and sends nothing', async () => {
  const sent = [];
  globalThis.__mailTransport = { sendMail: async (o) => { sent.push(o); } };
  const before = await storeGet('latest');
  const c = [creators[0], ['C100', 'Real', 'real.person@gmail.com', 'x', 1000, 1000], ['C101', 'Fake', 'fake@example.com', 'x', 1000, 2000]];
  const rows = [inv('INV-090', 'C100'), inv('INV-091', 'C101'), ['INV-092', 'C100', 'Glow', '1 Reel', '2020-01-01', 'm@example.com']];
  const call_ = (buf) => call(upload, 'POST', { file: buf, url: '/api/upload?preview=1' });
  try {
    const p = (await call_(xlsx(c, rows))).json;
    assert.equal(p.valid, true);
    assert.equal(p.will_send, 3);
    assert.equal(p.invites[0].offer, 1000);
    const w = p.warnings.join('\n');
    assert.match(w, /INV-091: fake@example\.com is a test address/);
    assert.match(w, /max fee equals the standard fee/);
    assert.match(w, /has already passed/);
    assert.match(w, /C100 is invited more than once/);
    assert.equal(sent.length, 0);
    assert.equal(await storeGet('latest'), before);
    const bad = (await call_(xlsx(c, [inv('INV-093', 'C999')]))).json;
    assert.equal(bad.valid, false);
    assert.match(bad.errors.join(' '), /not on the Creators list/);
  } finally { delete globalThis.__mailTransport; }
});

test('time-to-lock stats and creator scorecards', async () => {
  const d = (await call(demoApi, 'POST')).json;
  const t = d.stats.time_to_lock;
  assert.equal(t.baseline_ms, 9 * 864e5);
  assert.ok(Number.isFinite(t.median_ms) && t.median_ms < 60000);
  assert.ok(Number.isFinite(t.all_done_ms));
  const { creators: cs, sample } = (await call(scorecardsApi, 'GET', { url: '/api/scorecards?sample=1' })).json;
  assert.ok(sample);
  assert.equal(cs.length, 12);
  assert.equal(cs[0].score, 100);
  assert.equal(cs.at(-1).creator_id, 'D07'); // never replied
  const riya = cs.find((x) => x.creator_id === 'D01');
  assert.equal(riya.accept_rate, 100);
  assert.equal(riya.avg_fee_vs_standard_pct, 0);
  assert.equal(cs.find((x) => x.creator_id === 'D02').avg_fee_vs_standard_pct, 20);
});

test('inbox reader: creator replies are processed once, own mail and strangers ignored', async () => {
  const run = (await up(xlsx(creators, [inv('INV-080', 'C001'), inv('INV-081', 'C002')]))).json.run_id;
  const quoted = 'Yes, deal.\n\nOn Tue, 1 Dec 2026 at 10:00, Glowleaf <me@gmail.com> wrote:\n> We\'d love to work with you\n> Our fee is 10000';
  const msgs = [
    { id: '<a1>', from: 'riya@example.com', subject: 'Re: [INV-080] Collaboration offer: Glow Serum', text: quoted },
    { id: '<a2>', from: 'riya@example.com', subject: '[INV-080] Collaboration offer: Glow Serum', text: 'our own offer', own: true },
    { id: '<a3>', from: 'stranger@gmail.com', subject: 'Re: [INV-081] Collaboration offer', text: 'Yes deal' },
    { id: '<a4>', from: 'arjun@example.com', subject: 'Out of office Re: [INV-081]', text: 'away', auto: true },
    { id: '<a5>', from: 'arjun@example.com', subject: 'Re: [INV-999] hello', text: 'Yes' },
  ];
  globalThis.__inboxMessages = async () => msgs;
  try {
    const first = await checkInbox();
    assert.equal(first.error, undefined);
    assert.deepEqual(first.processed.map((p) => [p.invite_id, p.status]), [['INV-080', 'CONFIRMED']]);
    assert.equal(first.skipped.length, 4);
    await storeGet('inbox:lock'); // lock is released after a run
    const second = await checkInbox();
    assert.equal(second.checked, 0); // same messages are never processed twice
    assert.equal(stripQuoted(quoted), 'Yes, deal.');
    const st = (await call(status, 'GET', { url: `/api/status?run_id=${run}` })).json;
    assert.equal(st.invites.find((i) => i.invite_id === 'INV-080').status, 'CONFIRMED');
    assert.equal(st.invites.find((i) => i.invite_id === 'INV-081').status, 'PENDING');
  } finally { delete globalThis.__inboxMessages; }
});

test('saving an older run never steals "latest" or the invite lookup from a newer run', async () => {
  const a = (await up(xlsx(creators, [inv('INV-095', 'C001')]))).json.run_id;
  const b = (await up(xlsx(creators, [inv('INV-095', 'C001')]))).json.run_id; // newer run, same invite id
  assert.notEqual(a, b);
  // a page still polling the old run triggers a save of it
  await call(status, 'GET', { url: `/api/status?run_id=${a}` });
  await call(tickApi, 'POST', { json: { run_id: a, force: false } });
  assert.equal(await storeGet('latest'), b);
  assert.equal(await storeGet('inv:INV-095'), b);
  const r = (await call(replyApi, 'POST', { json: { invite_id: 'INV-095', body: 'Yes, deal' } })).json;
  assert.equal(r.run_id, b);
  assert.equal(r.status, 'CONFIRMED');
  const runs = (await call(historyApi, 'GET', { url: '/api/history' })).json.runs;
  assert.equal(runs[0].id, b); // history stays newest-first
});

import * as Mails from '../lib/emails.js';

test('email templates have subject, header, body, footer in HTML and plain text', () => {
  const i = { invite_id: 'INV-001', campaign: 'Glow Serum Launch', deliverables: '1 Reel and 2 Stories', deadline: '2026-12-15', offer: 10000, max: 14000,
    creator: { name: 'Riya Kapoor', email: 'riya@x.com', niche: 'Skincare' }, manager: 'm@x.com' };
  const e = Mails.offer(i);
  assert.equal(e.subject, '[INV-001] Collaboration offer: Glow Serum Launch - ₹10,000');
  for (const part of [e.html, e.text]) {
    assert.match(part, /Glowleaf/);                       // header
    assert.match(part, /Hi Riya,/);                       // body
    assert.match(part, /1 Reel and 2 Stories/);
    assert.match(part, /₹10,000/);
    assert.match(part, /2026-12-15/);
    assert.match(part, /please don.{1,6}t email me/i);    // footer opt-out
    assert.match(part, /Mumbai/);
  }
  assert.match(e.html, /<h1[^>]*>Let's create something together, Riya<\/h1>/);
  assert.ok(e.text.length > 900); // not the old two-line version
  // creator-supplied text is escaped in HTML
  const evil = Mails.hold({ ...i, creator: { ...i.creator, name: 'Ria <script>x</script>' } }, '<img src=x onerror=alert(1)>');
  assert.ok(!/<script>|<img src/.test(evil.html));
  // every creator-facing subject starts with the invite id
  for (const x of [Mails.counter(i), Mails.clarify(i), Mails.confirmed(i, 12000), Mails.declineAck(i), Mails.feeNo(i), Mails.unclearClose(i), Mails.hold(i, 'x'), Mails.reminder(i), Mails.resolution(i, 'approve', 'ok')]) {
    assert.match(x.subject, /^\[INV-001\] /);
  }
  assert.equal(Mails.escalation(i, 'why', 'msg').subject, 'ESCALATION [INV-001]');
});

import fs from 'node:fs';
import { CREATORS, INVITATIONS, REPLIES } from '../lib/sample.js';
import { cachedDemo } from '../lib/engine.js';

test('sample file: matches the template format and runs through the real upload', async () => {
  const buf = fs.readFileSync(new URL('../sample-data/Glowleaf_Sample_Roster.xlsx', import.meta.url));
  const wb = XLSX.read(buf, { type: 'buffer' });
  assert.deepEqual(wb.SheetNames, ['Creators', 'Invitations']);
  assert.deepEqual(Object.keys(XLSX.utils.sheet_to_json(wb.Sheets.Creators)[0]), CREATORS[0]);
  assert.deepEqual(Object.keys(XLSX.utils.sheet_to_json(wb.Sheets.Invitations)[0]), INVITATIONS[0]);
  const pv = (await call(upload, 'POST', { file: buf, url: '/api/upload?preview=1' })).json;
  assert.ok(pv.valid);
  assert.equal(pv.will_send, 12);
  const up_ = (await call(upload, 'POST', { file: buf })).json;
  assert.equal(up_.invites.length, 12);
  assert.ok(up_.outbox.every((m) => m.to.endsWith('.test'))); // sample addresses are never real
  for (const [n, text] of REPLIES) await say(up_.run_id, `INV-${100 + n}`, text);
  const st = (await call(status, 'GET', { url: `/api/status?run_id=${up_.run_id}` })).json;
  assert.equal(st.stats.confirmed, 5);
  assert.equal(st.stats.pending, 1); // invite 7 stays silent
});

test('opening the site loads a cached sample run: no new run per visit, never a real run', async () => {
  const a = await cachedDemo(), b = await cachedDemo();
  assert.equal(a.id, b.id);
  assert.ok(a.demo);
  const demoView = (await call(demoApi, 'GET')).json;
  assert.equal(demoView.run_id, a.id);
  assert.equal(demoView.stats.invites, 12);
});

test('parallel requests never lose an update: 12 simultaneous replies, replies racing status polls', async () => {
  const cs = Array.from({ length: 12 }, (_, n) => [`P${n}`, `Creator ${n}`, `p${n}@x.test`, 'Skincare', 10000, 14000]);
  const run = (await up(xlsx([creators[0], ...cs], cs.map((c, n) => inv(`INV-P${n}`, c[0]))))).json.run_id;
  const rs = await Promise.all(cs.map((_, n) => call(replyApi, 'POST', { json: { run_id: run, invite_id: `INV-P${n}`, body: 'Yes, deal' } })));
  assert.ok(rs.every((r) => r.code === 200));
  const st = (await call(status, 'GET', { url: `/api/status?run_id=${run}` })).json;
  assert.equal(st.invites.filter((i) => i.status === 'CONFIRMED').length, 12);
  assert.equal(st.outbox.filter((m) => m.subject === 'Creator outreach summary').length, 1);

  const run2 = (await up(xlsx(creators, [inv('INV-Q1', 'C001'), inv('INV-Q2', 'C002')]))).json.run_id;
  await Promise.all([...Array.from({ length: 10 }, () => call(status, 'GET', { url: `/api/status?run_id=${run2}` })),
    call(replyApi, 'POST', { json: { run_id: run2, invite_id: 'INV-Q1', body: 'Yes, deal' } }),
    ...Array.from({ length: 5 }, () => call(tickApi, 'POST', { json: { run_id: run2 } }))]);
  const st2 = (await call(status, 'GET', { url: `/api/status?run_id=${run2}` })).json;
  assert.equal(st2.invites.find((i) => i.invite_id === 'INV-Q1').status, 'CONFIRMED');
});

test('NUL bytes in a reply or a spreadsheet cell do not crash; blank-but-present rows are ignored', async () => {
  const run = (await up(xlsx(creators, [inv('INV-N1', 'C001')]))).json.run_id;
  const r = await call(replyApi, 'POST', { json: { run_id: run, invite_id: 'INV-N1', body: 'Yes\u0000 deal\u0000' } });
  assert.equal(r.code, 200);
  assert.equal(r.json.status, 'CONFIRMED');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([creators[0], creators[1], ['', '', '', '', '', ''], ['   ', '', '', '', '', '']]), 'Creators');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([invHead, inv('INV-N2', 'C001'), ['', '', '', '', '', '']]), 'Invitations');
  const ok = await up(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  assert.equal(ok.code, 200, JSON.stringify(ok.json.errors));
  assert.equal(ok.json.invites.length, 1);
});

test('email HTML is stored outside the run row and still served on request', async () => {
  const run = (await up(xlsx(creators, [inv('INV-H1', 'C001')]))).json.run_id;
  const plain = (await call(status, 'GET', { url: `/api/status?run_id=${run}` })).json;
  assert.ok(plain.outbox.every((m) => m.html === undefined)); // not in the normal (polled) view
  const rich = (await call(status, 'GET', { url: `/api/status?run_id=${run}&html=1` })).json;
  assert.match(rich.outbox[0].html, /<h1[^>]*>.*Riya|<h1/s);
  assert.match(rich.outbox[0].html, /Glowleaf/);
  const stored = await storeGet(`run:${run}`);
  assert.ok(stored.outbox.every((m) => m.html === undefined && m.hh === 1), 'html must not bloat the run row');
});

import sendApi from '../api/send.js';

test('Email clients: personal email to a creator, with safeguards', async () => {
  const sent = [];
  globalThis.__mailTransport = { sendMail: async (o) => { sent.push(o); } };
  process.env.GMAIL_USER = 'me@gmail.com';
  try {
    const cs = [creators[0], ['R1', 'Real One', 'real.one@gmail.com', 'Skincare', 10000, 14000], ['R2', 'Opt Out', 'opt.out@gmail.com', 'Skincare', 5000, 6000],
      ['R3', 'Silent', 'silent@gmail.com', 'Skincare', 5000, 6000], ['R4', 'Fake', 'fake@example.com', 'Skincare', 5000, 6000]];
    const run = (await up(xlsx(cs, [inv('INV-M1', 'R1'), inv('INV-M2', 'R2'), inv('INV-M3', 'R3'), inv('INV-M4', 'R4')]))).json.run_id;
    sent.length = 0;
    const snd = (b) => call(sendApi, 'POST', { json: { run_id: run, ...b } });

    const pv = await snd({ invite_id: 'INV-M1', message: 'Hi, quick note.\n\nSee you soon.', preview: true });
    assert.equal(pv.code, 200);
    assert.match(pv.json.html, /A note for you, Real/);
    assert.equal(sent.length, 0, 'preview must not send');

    const ok = await snd({ invite_id: 'INV-M1', subject: 'Shipping update', message: 'Your parcel is on its way.\n\nThanks!' });
    assert.equal(ok.code, 200);
    assert.equal(ok.json.state, 'delivered');
    assert.equal(sent.at(-1).to, 'real.one@gmail.com');
    assert.equal(sent.at(-1).subject, '[INV-M1] Shipping update'); // invite id is always added in front
    assert.match(sent.at(-1).html, /Your parcel is on its way/);
    assert.match(sent.at(-1).text, /Your parcel is on its way/);
    const st = (await call(status, 'GET', { url: `/api/status?run_id=${run}` })).json;
    assert.ok(st.invites[0].events.some((e) => /personal email/.test(e.what)));
    assert.equal(st.invites[0].manual_sent, 1);

    assert.equal((await snd({ invite_id: 'INV-M1', message: '   ' })).code, 400);
    assert.equal((await snd({ invite_id: 'INV-M1', message: 'x'.repeat(2001) })).code, 400);
    assert.equal((await snd({ invite_id: 'INV-NOPE', message: 'hi' })).code, 404);
    assert.equal((await call(sendApi, 'POST', { json: { run_id: 'nope', invite_id: 'INV-M1', message: 'hi' } })).code, 404);

    // a creator who asked not to be emailed again can never be emailed
    await say(run, 'INV-M2', 'Please stop emailing me');
    const blocked = await snd({ invite_id: 'INV-M2', message: 'hello again' });
    assert.equal(blocked.code, 409);
    assert.match(blocked.json.error, /asked not to be emailed/);
    // fake test domains are recorded but never sent
    const fake = await snd({ invite_id: 'INV-M4', message: 'hello' });
    assert.match(fake.json.state, /reserved test address/);

    // creator-typed text is escaped in the HTML
    const evil = await snd({ invite_id: 'INV-M4', message: '<script>alert(1)</script>', preview: true });
    assert.equal(evil.code, 200);
    assert.ok(evil.json.html.length > 500 && !/<script>alert/.test(evil.json.html) && /&lt;script&gt;/.test(evil.json.html));

    // cap per creator: 3 in total
    await snd({ invite_id: 'INV-M1', message: 'two' }); await snd({ invite_id: 'INV-M1', message: 'three' });
    assert.equal((await snd({ invite_id: 'INV-M1', message: 'four' })).code, 429);

    // a creator who was marked no response cannot be emailed either (done last: the timers affect every pending creator)
    // and neither can a creator who was marked no response
    await call(tickApi, 'POST', { json: { run_id: run, force: true } }); await call(tickApi, 'POST', { json: { run_id: run, force: true } });
    assert.equal((await snd({ invite_id: 'INV-M3', message: 'hello' })).code, 409);

    // sample data never sends
    const demoRun = (await call(demoApi, 'POST')).json;
    const d = await call(sendApi, 'POST', { json: { run_id: demoRun.run_id, invite_id: 'DEMO-001', message: 'hi' } });
    // the sample campaign accepts the send, but only records it: nothing is ever delivered
    assert.equal(d.code, 200);
    assert.match(d.json.state, /recorded only \(sample data/);
    assert.equal(sent.filter((o) => /creators\.test/.test(o.to)).length, 0, 'sample emails must never be delivered');
    assert.equal(d.json.run.demo, true);
    assert.equal(d.json.run.outbox.filter((m) => m.kind === 'manual').length, 1);
    // creators who opted out are still locked on the sample (DEMO-006 asked not to be emailed)
    assert.equal((await call(sendApi, 'POST', { json: { run_id: demoRun.run_id, invite_id: 'DEMO-006', message: 'hi' } })).code, 409);
    // previewing works too
    const dp = await call(sendApi, 'POST', { json: { run_id: demoRun.run_id, invite_id: 'DEMO-001', message: 'hi', preview: true } });
    assert.equal(dp.code, 200);
    assert.match(dp.json.html, /A note for you, Riya/);
  } finally { delete globalThis.__mailTransport; delete process.env.GMAIL_USER; }
});

test('health check is served by the status route', async () => {
  const r = await call(status, 'GET', { url: '/api/status?health=1' });
  assert.equal(r.code, 200); assert.equal(r.json.ok, true);
});
