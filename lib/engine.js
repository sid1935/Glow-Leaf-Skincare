import * as XLSX from 'xlsx';
import nodemailer from 'nodemailer';
import { randomUUID } from 'node:crypto';
import { get, set } from './store.js';
import { classify } from './classify.js';

const MIN = 60000;
const REMIND_AFTER = +(process.env.REMIND_AFTER_MIN || 30) * MIN;
const GIVEUP_AFTER = +(process.env.GIVEUP_AFTER_MIN || 30) * MIN; // 30+30 min, inside the 2h target
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const num = (v) => Number(String(v ?? '').replace(/[^\d.]/g, ''));
const str = (v) => String(v ?? '').trim();

// ---------- parse + validate ----------
export function parseWorkbook(buf) {
  let wb;
  try { wb = XLSX.read(buf, { type: 'buffer' }); } catch { return { errors: ['The upload is not a readable Excel (.xlsx) file.'] }; }
  const sheet = (name) => {
    const real = wb.SheetNames.find((n) => n.trim().toLowerCase() === name.toLowerCase());
    if (!real) return null;
    return XLSX.utils.sheet_to_json(wb.Sheets[real], { defval: '', raw: false }).map((r) =>
      Object.fromEntries(Object.entries(r).map(([k, v]) => [k.trim().toLowerCase(), v])));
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
    byId.set(id, { id, name: str(c.name), email: str(c.email), standard: s, max: m });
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
function mail(run, to, subject, body, kind) {
  const m = { to, subject, body, at: new Date().toISOString(), ...(kind && { kind }) };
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
      await tx.sendMail({ from: { name, address: user }, to: m.to, subject: m.subject, text: m.body, headers: { 'X-Glowleaf-Outbound': '1' } });
      m.sent = true;
    } catch (e) { m.error = `send failed: ${String(e.message).slice(0, 80)}`; }
  })); // parallel so a 15-creator upload finishes inside the serverless time limit
}

const now = () => Date.now();
// Timeline entry shown in the dashboard: what happened, and the rule that made it happen.
const ev = (i, what, why = '') => (i.events ??= []).push({ at: new Date().toISOString(), what, why });
const view = (i) => ({ invite_id: i.invite_id, status: i.status, fee: i.fee });

function offerBody(i, extra = '') {
  return `Hi ${i.creator.name},\n\nWe'd love to work with you on "${i.campaign}": ${i.deliverables}, to be posted by ${i.deadline}.\n` +
    `${extra}Our fee for this is ${i.offer}. Does that work for you? Please reply with a clear yes, or tell us what fee you'd like.\n\nTeam Glowleaf`;
}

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
      mail(run, i.creator.email, `[${i.invite_id}] Collaboration offer: ${i.campaign}`, offerBody(i));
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
  await set(`run:${run.id}`, run);
  if (run.demo) return; // demo runs must never hijack "latest" or the invite lookup
  if (isNew) {
    await set('latest', run.id);
    for (const i of run.invites) await set(`inv:${i.invite_id}`, run.id);
  }
  const count = (s) => run.invites.filter((i) => i.status === s).length;
  const entry = { id: run.id, created: run.created, rejected: run.rejected, total: run.invites.length, confirmed: count('CONFIRMED') };
  const runs = (await get('runs')) ?? [];
  const at = runs.findIndex((r) => r.id === run.id);
  if (at === -1) runs.unshift(entry); else runs[at] = entry; // keep newest-first order
  await set('runs', runs.slice(0, 50));
}

export async function findRun(runId, inviteId) {
  const id = runId || (inviteId && (await get(`inv:${inviteId}`))) || (await get('latest'));
  return id ? get(`run:${id}`) : null;
}

export async function reply(run, inviteId, body) {
  const i = run.invites.find((x) => x.invite_id === inviteId);
  if (!i) return null;
  if (i.status !== 'PENDING') return { ...view(i), note: 'closed; reply ignored' };
  const c = await classify(body, i.offer);
  const to = i.creator.email;
  const re = `[${i.invite_id}] Re: ${i.campaign}`;
  i.lastContact = now();
  let action = c.intent;
  const label = c.intent === 'ask_fee' ? `asked for ${c.amount}` : c.intent;
  ev(i, `Creator replied: "${body.slice(0, 140)}"`, `Read as: ${label}`);
  const escalate = (reason) => {
    close(run, i, 'ESCALATED');
    i.escalation = { reason, message: body, at: new Date().toISOString() };
    mail(run, i.manager, `ESCALATION [${i.invite_id}]`, `${i.creator.name} <${to}> replied to ${i.invite_id} (${i.campaign}).\nReason: ${reason}\nCurrent offer: ${i.offer} (max approved: ${i.max}).\n\nTheir message:\n${body}`);
    ev(i, 'Escalated to the manager', reason);
  };

  if (c.intent === 'optout') {
    close(run, i, 'DECLINED'); // no email: they asked not to be contacted
    ev(i, 'Closed as DECLINED, no further email', 'Creator asked not to be contacted');
  } else if (c.intent === 'hostile') {
    escalate('Hostile or threatening tone; needs a human, no automatic reply sent');
  } else if (c.intent === 'special_request') {
    escalate('Asked for something outside the brief (e.g. exclusivity or ad reuse)');
    mail(run, to, re, `Hi ${i.creator.name},\n\nThanks for your note. We've passed your request to our brand manager, who will get back to you directly.\n\nTeam Glowleaf`);
    ev(i, 'Holding reply sent to the creator', 'We neither agree nor refuse; the manager decides');
  } else if (c.intent === 'decline') {
    close(run, i, 'DECLINED');
    mail(run, to, re, `Hi ${i.creator.name},\n\nNo problem, thanks for letting us know. We hope to work together another time.\n\nTeam Glowleaf`);
    ev(i, 'Closed as DECLINED', 'Creator clearly said no');
  } else if (c.intent === 'accept') {
    close(run, i, 'CONFIRMED', i.offer);
    mail(run, to, re, `Hi ${i.creator.name},\n\nConfirmed: ${i.deliverables} for "${i.campaign}" at ${i.offer}, posted by ${i.deadline}. Thank you!\n\nTeam Glowleaf`);
    ev(i, `CONFIRMED at ${i.offer}`, 'Clear yes to the fee on the table');
  } else if (c.intent === 'ask_fee') {
    if (c.amount <= i.max) {
      close(run, i, 'CONFIRMED', c.amount);
      mail(run, to, re, `Hi ${i.creator.name},\n\nAgreed: ${i.deliverables} for "${i.campaign}" at ${c.amount}, posted by ${i.deadline}. Thank you!\n\nTeam Glowleaf`);
      ev(i, `CONFIRMED at ${c.amount}`, `${c.amount} is within the approved max of ${i.max}`);
    } else if (!i.countered) {
      i.countered = true;
      i.offer = i.max;
      action = 'counter';
      mail(run, to, re, offerBody(i, 'We can stretch a little further. '));
      ev(i, `Countered once at the max, ${i.max}`, `${c.amount} is above the approved max; one counter allowed`);
    } else {
      close(run, i, 'DECLINED');
      mail(run, to, re, `Hi ${i.creator.name},\n\nThank you, but ${i.max} is the most we can offer for this campaign, so we'll have to pass this time. We hope to work together in future.\n\nTeam Glowleaf`);
      ev(i, 'Closed as DECLINED with a polite no', `Still asking above ${i.max} after the one counter`);
    }
  } else if (!i.clarified) {
    i.clarified = true;
    action = 'clarify';
    mail(run, to, re, `Hi ${i.creator.name},\n\nSorry, we weren't sure what you meant. Could you reply with a clear yes to ${i.offer}, or tell us the fee you'd like?\n\nTeam Glowleaf`);
    ev(i, 'Asked for clarification', 'Reply was unclear; one clarification allowed');
  } else {
    close(run, i, 'DECLINED'); // still unclear after one clarification = no
    mail(run, to, re, `Hi ${i.creator.name},\n\nWe couldn't confirm a deal, so we'll close this one for now. Thanks for your time.\n\nTeam Glowleaf`);
    ev(i, 'Closed as DECLINED', 'Still unclear after one clarification, so treated as a no');
  }
  maybeSummary(run);
  await save(run);
  return { ...view(i), action, ...(c.llm_error && { llm_error: c.llm_error }) };
}

export async function tick(run, force = false) {
  for (const i of run.invites) {
    if (i.status !== 'PENDING') continue;
    const wait = i.reminded ? GIVEUP_AFTER : REMIND_AFTER;
    if (!force && now() - i.lastContact < wait) continue;
    if (!i.reminded) {
      i.reminded = true;
      i.lastContact = now();
      mail(run, i.creator.email, `[${i.invite_id}] Reminder: ${i.campaign}`, `Hi ${i.creator.name},\n\nA quick reminder about our offer of ${i.offer} for "${i.campaign}". Please reply with a yes, or the fee you'd like.\n\nTeam Glowleaf`);
      ev(i, 'Reminder sent', 'No reply yet; one reminder allowed');
    } else {
      close(run, i, 'NO_RESPONSE');
      ev(i, 'Marked NO_RESPONSE, no more contact', 'Still silent after the one reminder');
    }
  }
  maybeSummary(run);
  await save(run);
}

// Manager's decision on an escalated invite. The invite stays ESCALATED (it is already in the summary);
// the creator is told the outcome and, on approval, that the manager will finish the deal directly.
export async function resolve(run, inviteId, decision, note = '') {
  const i = run.invites.find((x) => x.invite_id === inviteId);
  if (!i) return { code: 404, error: 'unknown_invite' };
  if (i.status !== 'ESCALATED') return { code: 409, error: 'not_escalated' };
  if (i.resolution) return { code: 409, error: 'already_resolved' };
  if (!['approve', 'decline'].includes(decision)) return { code: 400, error: 'decision must be approve or decline' };
  const re = `[${i.invite_id}] Re: ${i.campaign}`;
  const extra = note ? `\n\nNote from the manager: ${String(note).slice(0, 500)}` : '';
  i.resolution = { decision, note: String(note).slice(0, 500), at: new Date().toISOString() };
  mail(run, i.creator.email, re, decision === 'approve'
    ? `Hi ${i.creator.name},\n\nGood news: our brand manager has approved your request. They will contact you directly to finalise the details.${extra}\n\nTeam Glowleaf`
    : `Hi ${i.creator.name},\n\nThank you for asking. Unfortunately we can't accommodate that request for this campaign.${extra}\n\nTeam Glowleaf`);
  ev(i, `Manager ${decision === 'approve' ? 'approved' : 'declined'} the request`, 'Decision made in the escalation inbox');
  await save(run);
  return { code: 200, ...view(i), resolution: i.resolution };
}

// Emails the run's report to an address the user types, with an optional message of their own on top.
// Capped per run: this is an open page, so it must not become a way to mail arbitrary text to anyone.
const MAX_REPORTS = 5;
export async function sendReport(run, { to, subject, message } = {}) {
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
  const m = mail(run, to, subject, body, 'report');
  await save(run);
  const state = m.sent ? 'delivered' : m.error ? m.error : run.demo ? 'recorded only (sample data never sends)' : 'recorded only (email sending is not configured)';
  return { code: 200, to, subject, state, sent: !!m.sent };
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

export function publicView(run) {
  return {
    run_id: run.id,
    demo: !!run.demo,
    rejected: run.rejected,
    errors: run.errors,
    done: !run.rejected && run.invites.every((i) => i.status !== 'PENDING'),
    stats: stats(run),
    invites: run.invites.map((i) => ({
      ...view(i), creator: i.creator.name, creator_id: i.creator.id, email: i.creator.email, campaign: i.campaign,
      standard_fee: i.standard, max_fee: i.max, offer: i.offer, events: i.events ?? [],
      escalation: i.escalation ?? null, resolution: i.resolution ?? null,
    })),
    outbox: run.outbox.map(({ to, subject, body, at, sent, error, kind }) => ({ to, subject, body, at, ...(kind && { kind }), ...(sent && { sent }), ...(error && { error }) })),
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
  const runs = (await get('runs')) ?? [];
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
  const ids = sample ? [] : ((await get('runs')) ?? []).slice(0, 30);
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

// ---------- sample data ----------
const DEMO_CREATORS = [
  ['creator_id', 'name', 'email', 'niche', 'standard_fee', 'max_fee'],
  ['D01', 'Riya Kapoor', 'riya@demo.test', 'Skincare', 10000, 14000],
  ['D02', 'Arjun Mehta', 'arjun@demo.test', 'Skincare', 5000, 6000],
  ['D03', 'Meera Nair', 'meera@demo.test', 'Skincare', 8000, 9000],
  ['D04', 'Kabir Shah', 'kabir@demo.test', 'Beauty', 7000, 8000],
  ['D05', 'Isha Verma', 'isha@demo.test', 'Beauty', 6000, 7000],
  ['D06', 'Dev Malhotra', 'dev@demo.test', 'Wellness', 6000, 7000],
  ['D07', 'Zoya Khan', 'zoya@demo.test', 'Skincare', 9000, 11000],
  ['D08', 'Neil Fernandes', 'neil@demo.test', 'Beauty', 5500, 6500],
];
const DEMO_SCRIPT = [
  ['DEMO-001', "Sounds good, I'm in"],
  ['DEMO-002', 'Could you do 6000?'],
  ['DEMO-003', 'I want 12000 for this'],
  ['DEMO-003', 'No, 12000 or nothing'],
  ['DEMO-004', 'Yes, but I need exclusivity for 6 months'],
  ['DEMO-005', 'hmm let me think'],
  ['DEMO-005', 'not sure really'],
  ['DEMO-006', 'Please stop emailing me'],
  ['DEMO-008', 'This is a scam, I will talk to my lawyer'],
];

export async function demo() {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(DEMO_CREATORS), 'Creators');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['invite_id', 'creator_id', 'campaign', 'deliverables', 'post_deadline', 'manager_email'],
    ...DEMO_CREATORS.slice(1).map((c, n) => [`DEMO-00${n + 1}`, c[0], 'Glow Serum Launch', '1 Reel and 2 Stories', '2026-12-15', 'manager@demo.test']),
  ]), 'Invitations');
  const run = await createRun(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), { demo: true });
  for (const [id, text] of DEMO_SCRIPT) await reply(run, id, text);
  await tick(run, true); // DEMO-007 never replies: reminder...
  await tick(run, true); // ...then NO_RESPONSE
  return run;
}
