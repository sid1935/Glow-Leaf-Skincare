import * as XLSX from 'xlsx';
import nodemailer from 'nodemailer';
import * as E from './emails.js';
import { CREATORS, INVITATIONS, REPLIES } from './sample.js';
import { randomUUID } from 'node:crypto';
import { get, set, list, withLock } from './store.js';
import { classify } from './classify.js';

const MIN = 60000;
const REMIND_AFTER = +(process.env.REMIND_AFTER_MIN || 30) * MIN;
const GIVEUP_AFTER = +(process.env.GIVEUP_AFTER_MIN || 30) * MIN; // 30+30 min, inside the 2h target
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const num = (v) => Number(String(v ?? '').replace(/[^\d.]/g, ''));
const clean = (v) => String(v ?? '').replace(/\u0000/g, '');
const str = (v) => clean(v).trim();

// ---------- parse + validate ----------
export function parseWorkbook(buf) {
  let wb;
  try { wb = XLSX.read(buf, { type: 'buffer' }); } catch { return { errors: ['The upload is not a readable Excel (.xlsx) file.'] }; }
  const sheet = (name) => {
    const real = wb.SheetNames.find((n) => n.trim().toLowerCase() === name.toLowerCase());
    if (!real) return null;
    return XLSX.utils.sheet_to_json(wb.Sheets[real], { defval: '', raw: false }).map((r) =>
      Object.fromEntries(Object.entries(r).map(([k, v]) => [k.trim().toLowerCase(), v])))
      .filter((r) => Object.values(r).some((v) => String(v ?? '').trim() !== ''));
  };
  const creators = sheet('Creators');
  const invites = sheet('Invitations');
  const errors = [];
  if (!creators) errors.push('Missing sheet: "Creators".');
  if (!invites) errors.push('Missing sheet: "Invitations".');
  const need = (rows, cols, label) => {
    if (!rows?.length) return true;
    const have = new Set(Object.keys(rows[0] ?? {}));
    const miss = cols.filter((c) => !have.has(c));
    if (miss.length) errors.push(`Sheet "${label}" is missing column(s): ${miss.join(', ')}.`);
    return !miss.length;
  };
  const okC = need(creators, ['creator_id', 'name', 'email', 'standard_fee', 'max_fee'], 'Creators');
  const okI = need(invites, ['invite_id', 'creator_id', 'campaign', 'deliverables', 'post_deadline', 'manager_email'], 'Invitations');
  if (invites && !invites.length) errors.push('Sheet "Invitations" has no invitations.');
  if (errors.length || !okC || !okI) return { errors, invites };

  const byId = new Map();
  for (const c of creators) {
    const id = str(c.creator_id);
    if (!id) { errors.push('A creator row has no creator_id.'); continue; }
    if (byId.has(id)) errors.push(`Duplicate creator_id ${id}.`);
    if (!EMAIL_RE.test(str(c.email))) errors.push(`Creator ${id} has no valid email.`);
    const s = num(c.standard_fee), m = num(c.max_fee);
    if (!(s > 0) || !(m > 0)) errors.push(`Creator ${id} has a missing or invalid fee.`);
    else if (m < s) errors.push(`Creator ${id} has max_fee below standard_fee.`);
    byId.set(id, { id, name: str(c.name), email: str(c.email), standard: s, max: m, niche: str(c.niche) });
  }
  const seen = new Set();
  const out = [];
  for (const r of invites) {
    const id = str(r.invite_id);
    if (!id) { errors.push('An invitation row has no invite_id.'); continue; }
    if (seen.has(id)) errors.push(`Duplicate invite_id ${id}.`);
    seen.add(id);
    const creator = byId.get(str(r.creator_id));
    if (!creator) errors.push(`${id}: creator ${str(r.creator_id) || '(blank)'} is not on the Creators list.`);
    if (!EMAIL_RE.test(str(r.manager_email))) errors.push(`${id}: manager email is missing or invalid.`);
    if (!str(r.campaign)) errors.push(`${id}: campaign is missing.`);
    out.push({ id, creator, campaign: str(r.campaign), deliverables: str(r.deliverables), deadline: str(r.post_deadline), manager: str(r.manager_email) });
  }
  return { errors, invites: out };
}

// ---------- email: outbox always; real delivery via Gmail SMTP when configured ----------
function mail(run, to, subject, body, kind, html) {
  const m = { to, subject, body, at: new Date().toISOString(), ...(kind && { kind }), ...(html && { html }) };
  run.outbox.push(m);
  return m;
}

// Addresses on reserved/test domains can never receive mail.
const isReserved = (to) => /@(example\.(com|org|net)|[^@]+\.(test|invalid|localhost|example))$/i.test(to);
const deliveryMode = () => (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD ? 'gmail' : 'record_only');

// Real delivery goes through Gmail SMTP and is off unless GMAIL_USER + GMAIL_APP_PASSWORD are set; demo runs never send.
// EMAIL_FROM is optional and only supplies the display name ("Glowleaf" or "Glowleaf <you@gmail.com>"):
// Gmail always sends from the authenticated account address.
// shortcut: outbound only; creator replies land in the Gmail inbox, not in the app (use POST /api/reply).
async function deliver(run) {
  const user = process.env.GMAIL_USER, pass = process.env.GMAIL_APP_PASSWORD;
  const tx = globalThis.__mailTransport ?? (user && pass ? nodemailer.createTransport({
    service: 'gmail', auth: { user, pass }, connectionTimeout: 8000, socketTimeout: 15000,
  }) : null);
  if (!tx || run.demo) return;
  const name = (process.env.EMAIL_FROM ?? '').replace(/<[^>]*>/g, '').replace(/"/g, '').trim() || 'Glowleaf';
  const todo = run.outbox.filter((m) => !m.attempted);
  await Promise.all(todo.map(async (m) => {
    m.attempted = true;
    // Reserved/test domains can never receive mail; sending would only bounce and hurt the sender's reputation.
    if (isReserved(m.to)) { m.error = 'skipped: reserved test address'; return; }
    try {
      // The header lets the inbox reader recognise (and ignore) our own mail, e.g. when a creator is the sender's own address.
      await tx.sendMail({ from: { name, address: user }, to: m.to, subject: m.subject, text: m.body, ...(m.html && { html: m.html }), headers: { 'X-Glowleaf-Outbound': '1' } });
      m.sent = true;
    } catch (e) { m.error = `send failed: ${String(e.message).slice(0, 80)}`; }
  })); // parallel so a 15-creator upload finishes inside the serverless time limit
}

const now = () => Date.now();
// Timeline entry shown in the dashboard: what happened, and the rule that made it happen.
const ev = (i, what, why = '') => (i.events ??= []).push({ at: new Date().toISOString(), what, why });
const view = (i) => ({ invite_id: i.invite_id, status: i.status, fee: i.fee });

// Records a rendered template (subject + text + html) in the outbox.
const send = (run, to, e, kind) => mail(run, to, e.subject, e.text, kind, e.html);

function close(run, i, status, fee = null) {
  i.status = status;
  i.fee = fee;
  i.closedAt = new Date().toISOString(); // feeds the time-to-lock meter
}

function maybeSummary(run) {
  if (run.rejected || run.summarySent || run.invites.some((i) => i.status === 'PENDING')) return;
  run.summarySent = true;
  const byMgr = new Map();
  for (const i of run.invites) byMgr.set(i.manager, [...(byMgr.get(i.manager) ?? []), i]);
  for (const [mgr, list] of byMgr) {
    mail(run, mgr, 'Creator outreach summary', list.map((i) => `${i.invite_id} | ${i.status} | ${i.status === 'CONFIRMED' ? i.fee : '-'}`).join('\n'));
  }
}

// ---------- flows ----------
export async function createRun(buf, { demo = false } = {}) {
  const run = { id: randomUUID(), created: new Date().toISOString(), demo, rejected: false, errors: [], invites: [], outbox: [], summarySent: false };
  const { errors, invites } = parseWorkbook(buf);
  if (errors.length) {
    run.rejected = true;
    run.errors = errors;
    const mgrs = new Set((invites ?? []).map((i) => str(i.manager ?? i.manager_email)).filter((m) => EMAIL_RE.test(m)));
    for (const m of mgrs) mail(run, m, 'Creator outreach upload rejected', `Nothing was sent to creators. Please fix the file and upload again:\n- ${errors.join('\n- ')}`);
  } else {
    for (const r of invites) {
      const i = {
        invite_id: r.id, creator: r.creator, campaign: r.campaign, deliverables: r.deliverables, deadline: r.deadline,
        manager: r.manager, standard: r.creator.standard, max: r.creator.max, offer: r.creator.standard,
        status: 'PENDING', fee: null, countered: false, clarified: false, reminded: false, lastContact: now(), events: [],
      };
      run.invites.push(i);
      send(run, i.creator.email, E.offer(i), 'offer');
      ev(i, `Offer sent at ${i.offer}`, 'Everyone starts at their standard fee');
    }
  }
  await save(run, true);
  return run;
}

// isNew: only a freshly created run may take over "latest" and the invite lookup. Later saves of an older run
// (a page still polling it, a late reply) must not steal them from a newer run with the same invite ids.
async function save(run, isNew = false) {
  await deliver(run);
  // every write goes out at once (one round trip, not one per row); the email HTML sits in its own rows so the run row stays small
  const writes = [];
  run.outbox.forEach((m, ix) => { if (m.html) { writes.push(set(`html:${run.id}:${ix}`, m.html)); delete m.html; m.hh = 1; } });
  writes.push(set(`run:${run.id}`, run));
  if (!run.demo) { // demo runs must never hijack "latest" or the invite lookup
    if (isNew) writes.push(set('latest', run.id), ...run.invites.map((i) => set(`inv:${i.invite_id}`, run.id)));
    const count = (st) => run.invites.filter((i) => i.status === st).length;
    writes.push(set(`ridx:${run.created}:${run.id}`, { id: run.id, created: run.created, rejected: run.rejected, total: run.invites.length, confirmed: count('CONFIRMED') }));
  }
  await Promise.all(writes);
}

// Newest first. Also reads the old single-list index so runs from before this change still show up.
export async function listRuns() {
  const [rows, legacy] = await Promise.all([list('ridx:', 50), get('runs')]);
  const seen = new Set(rows.map((r) => r.id));
  return [...rows, ...(legacy ?? []).filter((r) => !seen.has(r.id))].sort((a, b) => b.created.localeCompare(a.created)).slice(0, 50);
}

// Adds each email's HTML (stored in its own row) to a status view.
export async function attachHtml(view, run) {
  await Promise.all(view.outbox.map(async (m, ix) => {
    const h = run.outbox[ix]?.html ?? (run.outbox[ix]?.hh ? await get(`html:${run.id}:${ix}`) : null);
    if (h) m.html = h;
  }));
  return view;
}

// Run a change on the freshest copy of a run while holding its lock; the callback saves.
const withRun = (id, fn) => withLock(`run:${id}`, async () => {
  const run = await get(`run:${id}`);
  if (!run) throw new Error('run not found');
  return fn(run);
});

export async function findRun(runId, inviteId) {
  const id = runId || (inviteId && (await get(`inv:${inviteId}`))) || (await get('latest'));
  return id ? get(`run:${id}`) : null;
}

export async function reply(run0, inviteId, body) {
  body = clean(body);
  const cur = (await get(`run:${run0.id}`)) ?? run0; // freshest offer for the AI to see
  const i0 = cur.invites.find((x) => x.invite_id === inviteId);
  if (!i0) return null;
  if (i0.status !== 'PENDING') return { ...view(i0), note: 'closed; reply ignored' };
  const c = await classify(body, i0.offer); // slow, so done before taking the lock
  return withRun(run0.id, (run) => {
    const i = run.invites.find((x) => x.invite_id === inviteId);
    if (i.status !== 'PENDING') return { ...view(i), note: 'closed; reply ignored' }; // another request closed it meanwhile
    return applyReply(run, i, body, c);
  });
}

async function applyReply(run, i, body, c) {
  const to = i.creator.email;
  i.lastContact = now();
  let action = c.intent;
  const label = c.intent === 'ask_fee' ? `asked for ${c.amount}` : c.intent;
  ev(i, `Creator replied: "${body.slice(0, 140)}"`, `Read as: ${label}`);
  const escalate = (reason) => {
    close(run, i, 'ESCALATED');
    i.escalation = { reason, message: body, at: new Date().toISOString() };
    send(run, i.manager, E.escalation(i, reason, body), 'escalation');
    ev(i, 'Escalated to the manager', reason);
  };

  if (c.intent === 'optout') {
    i.optedOut = true;
    close(run, i, 'DECLINED'); // no email: they asked not to be contacted
    ev(i, 'Closed as DECLINED, no further email', 'Creator asked not to be contacted');
  } else if (c.intent === 'hostile') {
    escalate('Hostile or threatening tone; needs a human, no automatic reply sent');
  } else if (c.intent === 'special_request') {
    escalate('Asked for something outside the brief (e.g. exclusivity or ad reuse)');
    send(run, to, E.hold(i, body));
    ev(i, 'Holding reply sent to the creator', 'We neither agree nor refuse; the manager decides');
  } else if (c.intent === 'decline') {
    close(run, i, 'DECLINED');
    send(run, to, E.declineAck(i));
    ev(i, 'Closed as DECLINED', 'Creator clearly said no');
  } else if (c.intent === 'accept') {
    close(run, i, 'CONFIRMED', i.offer);
    send(run, to, E.confirmed(i, i.offer));
    ev(i, `CONFIRMED at ${i.offer}`, 'Clear yes to the fee on the table');
  } else if (c.intent === 'ask_fee') {
    if (c.amount <= i.max) {
      close(run, i, 'CONFIRMED', c.amount);
      send(run, to, E.confirmed(i, c.amount));
      ev(i, `CONFIRMED at ${c.amount}`, `${c.amount} is within the approved max of ${i.max}`);
    } else if (!i.countered) {
      i.countered = true;
      i.offer = i.max;
      action = 'counter';
      send(run, to, E.counter(i));
      ev(i, `Countered once at the max, ${i.max}`, `${c.amount} is above the approved max; one counter allowed`);
    } else {
      close(run, i, 'DECLINED');
      send(run, to, E.feeNo(i));
      ev(i, 'Closed as DECLINED with a polite no', `Still asking above ${i.max} after the one counter`);
    }
  } else if (!i.clarified) {
    i.clarified = true;
    action = 'clarify';
    send(run, to, E.clarify(i));
    ev(i, 'Asked for clarification', 'Reply was unclear; one clarification allowed');
  } else {
    close(run, i, 'DECLINED'); // still unclear after one clarification = no
    send(run, to, E.unclearClose(i));
    ev(i, 'Closed as DECLINED', 'Still unclear after one clarification, so treated as a no');
  }
  maybeSummary(run);
  await save(run);
  return { ...view(i), action, ...(c.llm_error && { llm_error: c.llm_error }) };
}

export async function tick(run0, force = false) {
  const due = (i) => i.status === 'PENDING' && (force || now() - i.lastContact >= (i.reminded ? GIVEUP_AFTER : REMIND_AFTER));
  if (!run0.invites.some(due)) return run0; // nothing to do: no lock, no write, so polling can never overwrite a reply
  return withRun(run0.id, (run) => tickIn(run, due));
}

async function tickIn(run, due) {
  let changed = false;
  for (const i of run.invites) {
    if (!due(i)) continue;
    changed = true;
    if (!i.reminded) {
      i.reminded = true;
      i.lastContact = now();
      send(run, i.creator.email, E.reminder(i), 'reminder');
      ev(i, 'Reminder sent', 'No reply yet; one reminder allowed');
    } else {
      close(run, i, 'NO_RESPONSE');
      ev(i, 'Marked NO_RESPONSE, no more contact', 'Still silent after the one reminder');
    }
  }
  const sent = run.summarySent;
  maybeSummary(run);
  if (changed || run.summarySent !== sent) await save(run);
  return run;
}

// Manager's decision on an escalated invite. The invite stays ESCALATED (it is already in the summary);
// the creator is told the outcome and, on approval, that the manager will finish the deal directly.
export const resolve = (run0, inviteId, decision, note = '') => withRun(run0.id, (run) => resolveIn(run, inviteId, decision, clean(note)));
async function resolveIn(run, inviteId, decision, note) {
  const i = run.invites.find((x) => x.invite_id === inviteId);
  if (!i) return { code: 404, error: 'unknown_invite' };
  if (i.status !== 'ESCALATED') return { code: 409, error: 'not_escalated' };
  if (i.resolution) return { code: 409, error: 'already_resolved' };
  if (!['approve', 'decline'].includes(decision)) return { code: 400, error: 'decision must be approve or decline' };
  i.resolution = { decision, note: String(note).slice(0, 500), at: new Date().toISOString() };
  send(run, i.creator.email, E.resolution(i, decision, i.resolution.note));
  ev(i, `Manager ${decision === 'approve' ? 'approved' : 'declined'} the request`, 'Decision made in the escalation inbox');
  await save(run);
  return { code: 200, ...view(i), resolution: i.resolution };
}

// Emails the run's report to an address the user types, with an optional message of their own on top.
// Capped per run: this is an open page, so it must not become a way to mail arbitrary text to anyone.
const MAX_REPORTS = 5;
export const sendReport = (run0, opts = {}) => withRun(run0.id, (run) => reportIn(run, opts));
async function reportIn(run, { to, subject, message } = {}) {
  to = str(to);
  subject = str(subject) || 'Creator outreach report';
  message = str(message).slice(0, 500);
  if (run.rejected) return { code: 400, error: 'This run was rejected, so there is no report.' };
  if (!EMAIL_RE.test(to)) return { code: 400, error: 'Enter a valid email address to send the report to.' };
  if (subject.length > 120) return { code: 400, error: 'Subject is too long (120 characters max).' };
  if (/^creator outreach summary$/i.test(subject) || /^ESCALATION\b/i.test(subject)) return { code: 400, error: 'Pick a different subject; that one is reserved for the automatic emails.' };
  if ((run.reports ?? 0) >= MAX_REPORTS) return { code: 429, error: `At most ${MAX_REPORTS} reports can be emailed per run.` };
  run.reports = (run.reports ?? 0) + 1;
  const s = stats(run);
  const open = run.invites.filter((i) => i.status === 'ESCALATED' && !i.resolution);
  const body = [
    message,
    `Report for run ${run.id.slice(0, 8)} (started ${run.created.slice(0, 16).replace('T', ' ')} UTC)`,
    run.invites.map((i) => `${i.invite_id} | ${i.status} | ${i.status === 'CONFIRMED' ? i.fee : '-'}`).join('\n'),
    `Confirmed ${s.confirmed} of ${s.invites} · confirmed spend ${s.confirmed_spend} · saved vs approved max ${s.saved_vs_max}`,
    open.length ? `Waiting for your decision:\n${open.map((i) => `${i.invite_id} (${i.creator.name}): ${i.escalation?.reason}`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
  const html = E.reportHtml({ message, run: run.id.slice(0, 8), waiting: open.map((i) => `${i.invite_id} (${i.creator.name}): ${i.escalation?.reason}`),
    lines: run.invites.map((i) => `${i.invite_id} | ${i.status} | ${i.status === 'CONFIRMED' ? i.fee : '-'}`),
    totals: [`Confirmed: ${s.confirmed} of ${s.invites}`, `Confirmed spend: ${E.inr(s.confirmed_spend)}`, `Saved vs approved max: ${E.inr(s.saved_vs_max)}`] });
  const m = mail(run, to, subject, body, 'report', html);
  await save(run);
  const state = m.sent ? 'delivered' : m.error ? m.error : run.demo ? 'recorded only (sample data never sends)' : 'recorded only (email sending is not configured)';
  return { code: 200, to, subject, state, sent: !!m.sent };
}

// Personal emails from the manager to one creator of the current run (Email clients page).
// Safeguards: only creators of this run, never to someone who asked not to be emailed or was marked NO_RESPONSE,
// capped per creator and per run (this is an open page), subject always starts with the invite id so replies thread correctly.
const MSG_MAX = 2000, PER_INVITE = 3, PER_RUN = 30;
const optedOut = (i) => !!i.optedOut || (i.events ?? []).some((e) => /asked not to be contacted/.test(e.why ?? ''));
function prepMessage(run, { invite_id, subject, message } = {}, sending = true) {
  if (run.rejected) return { code: 400, error: 'This run was rejected, so there is nobody to email.' };
  if (run.demo && sending) return { code: 400, error: 'Sample data never sends email. Upload a roster of your own first.' };
  const i = run.invites.find((x) => x.invite_id === str(invite_id));
  if (!i) return { code: 404, error: 'Pick one of the creators in this campaign.' };
  const text = clean(message).trim();
  if (!text) return { code: 400, error: 'Write a message first.' };
  if (text.length > MSG_MAX) return { code: 400, error: `The message is too long (${MSG_MAX} characters at most).` };
  let subj = str(subject) || `A note from Glowleaf: ${i.campaign}`;
  if (!subj.startsWith(`[${i.invite_id}]`)) subj = `[${i.invite_id}] ${subj}`;
  if (subj.length > 140) return { code: 400, error: 'The subject is too long (120 characters at most).' };
  if (optedOut(i)) return { code: 409, error: `${i.creator.name} asked not to be emailed again, so no email can be sent.` };
  if (i.status === 'NO_RESPONSE') return { code: 409, error: `${i.creator.name} was marked no response, and the system does not contact them again.` };
  return { i, subj, text };
}
export async function previewMessage(run, opts) {
  const p = prepMessage(run, opts, false); // previews are fine on the sample campaign
  if (p.code) return p;
  const e = E.manual(p.i, p.subj, p.text);
  return { code: 200, to: p.i.creator.email, subject: e.subject, html: e.html };
}
export const sendMessage = (run0, opts = {}) => withRun(run0.id, (run) => messageIn(run, opts));
async function messageIn(run, opts) {
  const p = prepMessage(run, opts);
  if (p.code) return p;
  if ((p.i.manual ?? 0) >= PER_INVITE) return { code: 429, error: `At most ${PER_INVITE} personal emails can be sent to the same creator.` };
  if ((run.manual ?? 0) >= PER_RUN) return { code: 429, error: `At most ${PER_RUN} personal emails can be sent per campaign.` };
  const m = send(run, p.i.creator.email, E.manual(p.i, p.subj, p.text), 'manual');
  p.i.manual = (p.i.manual ?? 0) + 1;
  run.manual = (run.manual ?? 0) + 1;
  ev(p.i, 'Manager sent a personal email', p.subj);
  await save(run);
  const state = m.sent ? 'delivered' : m.error ? m.error : 'recorded only (email sending is not configured)';
  return { code: 200, to: p.i.creator.email, subject: p.subj, state, sent: !!m.sent };
}

// ---------- views, stats, export ----------
export function stats(run) {
  const done = run.invites.filter((i) => i.status === 'CONFIRMED');
  const sum = (list, f) => list.reduce((a, i) => a + f(i), 0);
  const started = Date.parse(run.created);
  const lock = done.map((i) => Date.parse(i.closedAt) - started).filter(Number.isFinite).sort((a, b) => a - b);
  const closed = run.invites.map((i) => Date.parse(i.closedAt) - started);
  return {
    time_to_lock: {
      baseline_ms: 9 * 864e5, // the brief: about nine days to lock a campaign by hand
      median_ms: lock.length ? lock[Math.floor(lock.length / 2)] : null,
      fastest_ms: lock[0] ?? null,
      slowest_ms: lock.at(-1) ?? null,
      all_done_ms: closed.length && closed.every(Number.isFinite) ? Math.max(...closed) : null,
    },
    invites: run.invites.length,
    confirmed: done.length,
    declined: run.invites.filter((i) => i.status === 'DECLINED').length,
    no_response: run.invites.filter((i) => i.status === 'NO_RESPONSE').length,
    escalated: run.invites.filter((i) => i.status === 'ESCALATED').length,
    pending: run.invites.filter((i) => i.status === 'PENDING').length,
    approved_budget: sum(run.invites, (i) => i.max),
    confirmed_spend: sum(done, (i) => i.fee),
    saved_vs_max: sum(done, (i) => i.max - i.fee),
    at_or_below_standard: done.filter((i) => i.fee <= i.standard).length,
    above_standard: done.filter((i) => i.fee > i.standard).length,
  };
}

export function publicView(run, withHtml = false) {
  return {
    run_id: run.id,
    demo: !!run.demo,
    rejected: run.rejected,
    errors: run.errors,
    done: !run.rejected && run.invites.every((i) => i.status !== 'PENDING'),
    stats: stats(run),
    invites: run.invites.map((i) => ({
      ...view(i), creator: i.creator.name, creator_id: i.creator.id, email: i.creator.email, campaign: i.campaign,
      standard_fee: i.standard, max_fee: i.max, offer: i.offer, deliverables: i.deliverables, deadline: i.deadline, events: i.events ?? [],
      escalation: i.escalation ?? null, resolution: i.resolution ?? null, opted_out: optedOut(i), manual_sent: i.manual ?? 0,
    })),
    outbox: run.outbox.map(({ to, subject, body, at, sent, error, kind, html }) => ({ to, subject, body, at, ...(kind && { kind }), ...(withHtml && html && { html }), ...(sent && { sent }), ...(error && { error }) })),
  };
}

const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheet formula injection from creator names
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(run) {
  const head = ['invite_id', 'creator_id', 'creator', 'email', 'campaign', 'status', 'fee', 'standard_fee', 'max_fee', 'saved_vs_max'];
  const rows = run.invites.map((i) => [i.invite_id, i.creator.id, i.creator.name, i.creator.email, i.campaign, i.status,
    i.status === 'CONFIRMED' ? i.fee : '', i.standard, i.max, i.status === 'CONFIRMED' ? i.max - i.fee : '']);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
}

// Past runs; with a creator id, how that creator has negotiated across runs.
export async function history(creatorId) {
  const runs = await listRuns();
  if (!creatorId) return { runs };
  const rows = [];
  for (const r of runs.slice(0, 30)) {
    const run = await get(`run:${r.id}`);
    for (const i of run?.invites ?? []) {
      if (i.creator.id === creatorId) rows.push({ run_id: r.id, created: r.created, invite_id: i.invite_id, campaign: i.campaign, status: i.status, fee: i.fee, standard_fee: i.standard, max_fee: i.max });
    }
  }
  return { creator_id: creatorId, invites: rows };
}

// ---------- preview (dry run): validate and describe what would happen, send nothing, store nothing ----------
export function previewWorkbook(buf) {
  const { errors, invites } = parseWorkbook(buf);
  if (errors.length) return { valid: false, errors, warnings: [], invites: [] };
  const warnings = [];
  const seen = new Map();
  const today = new Date().setHours(0, 0, 0, 0);
  for (const r of invites) {
    seen.set(r.creator.id, [...(seen.get(r.creator.id) ?? []), r.id]);
    if (isReserved(r.creator.email)) warnings.push(`${r.id}: ${r.creator.email} is a test address, so no real email will be sent to it.`);
    if (isReserved(r.manager)) warnings.push(`${r.id}: manager address ${r.manager} is a test address, so reports to the manager won't be delivered.`);
    if (r.creator.max === r.creator.standard) warnings.push(`${r.id}: ${r.creator.name}'s max fee equals the standard fee, so there is no room to negotiate.`);
    const d = Date.parse(r.deadline);
    if (Number.isNaN(d)) warnings.push(`${r.id}: post deadline "${r.deadline}" isn't a recognisable date.`);
    else if (d < today) warnings.push(`${r.id}: post deadline ${r.deadline} has already passed.`);
  }
  for (const [id, list] of seen) if (list.length > 1) warnings.push(`Creator ${id} is invited more than once in this file (${list.join(', ')}).`);
  const delivery = deliveryMode();
  if (delivery !== 'gmail') warnings.push('Email sending is not configured, so emails will be recorded in the app but not delivered.');
  return {
    valid: true, errors: [], warnings, delivery, will_send: invites.length,
    invites: invites.map((r) => ({ invite_id: r.id, creator: r.creator.name, email: r.creator.email, campaign: r.campaign, deliverables: r.deliverables,
      deadline: r.deadline, offer: r.creator.standard, max_fee: r.creator.max, manager: r.manager, will_email: !isReserved(r.creator.email) && delivery === 'gmail' })),
  };
}

// ---------- creator scorecards: how each creator has behaved across past runs ----------
// score = 60 * accept rate + 25 * (1 - no-response rate) + 15 * reply speed (30 min or less = full, 24 h or more = none)
export async function scorecards({ sample = false } = {}) {
  const ids = sample ? [] : (await listRuns()).slice(0, 30);
  const runs = sample ? [await demo()] : await Promise.all(ids.map((r) => get(`run:${r.id}`)));
  const by = new Map();
  for (const run of runs.filter(Boolean)) {
    for (const i of run.invites) {
      const c = by.get(i.creator.id) ?? { creator_id: i.creator.id, name: i.creator.name, email: i.creator.email, invites: 0, confirmed: 0, declined: 0, no_response: 0, escalated: 0, pending: 0, ratios: [], mins: [] };
      by.set(i.creator.id, c);
      c.invites++;
      c[i.status.toLowerCase()]++;
      if (i.status === 'CONFIRMED') c.ratios.push(i.fee / i.standard);
      const offer = i.events?.[0], first = i.events?.find((e) => e.why?.startsWith('Read as: '));
      if (offer && first) c.mins.push((Date.parse(first.at) - Date.parse(offer.at)) / 60000);
    }
  }
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  return [...by.values()].map((c) => {
    const decided = c.invites - c.pending;
    const accept = decided ? c.confirmed / decided : 0;
    const noResp = decided ? c.no_response / decided : 0;
    const mins = avg(c.mins);
    const speed = mins === null ? 0.5 : Math.min(1, Math.max(0, (1440 - mins) / (1440 - 30)));
    const { ratios, mins: _m, ...rest } = c;
    return { ...rest, accept_rate: Math.round(accept * 100), avg_reply_minutes: mins === null ? null : Math.round(mins * 10) / 10,
      avg_fee_vs_standard_pct: ratios.length ? Math.round((avg(ratios) - 1) * 100) : null, score: Math.round(60 * accept + 25 * (1 - noResp) + 15 * speed) };
  }).sort((a, b) => b.score - a.score || b.confirmed - a.confirmed);
}

// ---------- sample data (the rows live in lib/sample.js, the same ones as sample-data/Glowleaf_Sample_Roster.xlsx) ----------
export const sampleWorkbook = () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(CREATORS), 'Creators');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(INVITATIONS), 'Invitations');
  return wb;
};

// A finished, scripted run of the sample campaign. Ids are DEMO-001.. so it can never be mistaken for a real invite.
export async function demo() {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(CREATORS), 'Creators');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(INVITATIONS.map((r, n) => (n ? [r[0].replace(/^INV-1/, 'DEMO-0'), ...r.slice(1)] : r))), 'Invitations');
  const run = await createRun(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), { demo: true });
  for (const [n, text] of REPLIES) await reply(run, `DEMO-${String(n).padStart(3, '0')}`, text);
  await tick(run, true); // silent creators get their one reminder...
  await tick(run, true); // ...then NO_RESPONSE
  await set('demo:current', { v: DEMO_VERSION, id: run.id });
  return get(`run:${run.id}`);
}

// The version changes whenever the sample data does, so a stale cached run is never shown.
const DEMO_VERSION = 'sample-12-v1';
export async function cachedDemo() {
  const cur = await get('demo:current');
  const run = cur?.v === DEMO_VERSION && (await get(`run:${cur.id}`));
  return run || demo();
}
