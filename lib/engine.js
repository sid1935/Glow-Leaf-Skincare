import * as XLSX from 'xlsx';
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

// ---------- email (outbox only) ----------
// shortcut: emails are recorded in run.outbox, not delivered; plug an SMTP/Resend call into mail() to go live.
function mail(run, to, subject, body) {
  run.outbox.push({ to, subject, body, at: new Date().toISOString() });
}

const now = () => Date.now();
const view = (i) => ({ invite_id: i.invite_id, status: i.status, fee: i.fee });

function offerBody(i, extra = '') {
  return `Hi ${i.creator.name},\n\nWe'd love to work with you on "${i.campaign}": ${i.deliverables}, to be posted by ${i.deadline}.\n` +
    `${extra}Our fee for this is ${i.offer}. Does that work for you? Please reply with a clear yes, or tell us what fee you'd like.\n\nTeam Glowleaf`;
}

function close(run, i, status, fee = null) {
  i.status = status;
  i.fee = fee;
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
export async function createRun(buf) {
  const run = { id: randomUUID(), created: new Date().toISOString(), rejected: false, errors: [], invites: [], outbox: [], summarySent: false };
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
        status: 'PENDING', fee: null, countered: false, clarified: false, reminded: false, lastContact: now(),
      };
      run.invites.push(i);
      mail(run, i.creator.email, `[${i.invite_id}] Collaboration offer: ${i.campaign}`, offerBody(i));
    }
  }
  await save(run);
  return run;
}

async function save(run) {
  await set(`run:${run.id}`, run);
  await set('latest', run.id);
  for (const i of run.invites) await set(`inv:${i.invite_id}`, run.id);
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

  if (c.intent === 'optout') {
    close(run, i, 'DECLINED'); // no email: they asked not to be contacted
  } else if (c.intent === 'special_request') {
    close(run, i, 'ESCALATED');
    mail(run, to, re, `Hi ${i.creator.name},\n\nThanks for your note. We've passed your request to our brand manager, who will get back to you directly.\n\nTeam Glowleaf`);
    mail(run, i.manager, `ESCALATION [${i.invite_id}]`, `${i.creator.name} <${to}> replied to ${i.invite_id} (${i.campaign}) with a request outside the brief.\nCurrent offer: ${i.offer} (max approved: ${i.max}).\n\nTheir message:\n${body}`);
  } else if (c.intent === 'decline') {
    close(run, i, 'DECLINED');
    mail(run, to, re, `Hi ${i.creator.name},\n\nNo problem, thanks for letting us know. We hope to work together another time.\n\nTeam Glowleaf`);
  } else if (c.intent === 'accept') {
    close(run, i, 'CONFIRMED', i.offer);
    mail(run, to, re, `Hi ${i.creator.name},\n\nConfirmed: ${i.deliverables} for "${i.campaign}" at ${i.offer}, posted by ${i.deadline}. Thank you!\n\nTeam Glowleaf`);
  } else if (c.intent === 'ask_fee') {
    if (c.amount <= i.max) {
      close(run, i, 'CONFIRMED', c.amount);
      mail(run, to, re, `Hi ${i.creator.name},\n\nAgreed: ${i.deliverables} for "${i.campaign}" at ${c.amount}, posted by ${i.deadline}. Thank you!\n\nTeam Glowleaf`);
    } else if (!i.countered) {
      i.countered = true;
      i.offer = i.max;
      action = 'counter';
      mail(run, to, re, offerBody(i, 'We can stretch a little further. '));
    } else {
      close(run, i, 'DECLINED');
      mail(run, to, re, `Hi ${i.creator.name},\n\nThank you, but ${i.max} is the most we can offer for this campaign, so we'll have to pass this time. We hope to work together in future.\n\nTeam Glowleaf`);
    }
  } else if (!i.clarified) {
    i.clarified = true;
    action = 'clarify';
    mail(run, to, re, `Hi ${i.creator.name},\n\nSorry, we weren't sure what you meant. Could you reply with a clear yes to ${i.offer}, or tell us the fee you'd like?\n\nTeam Glowleaf`);
  } else {
    close(run, i, 'DECLINED'); // still unclear after one clarification = no
    mail(run, to, re, `Hi ${i.creator.name},\n\nWe couldn't confirm a deal, so we'll close this one for now. Thanks for your time.\n\nTeam Glowleaf`);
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
    } else {
      close(run, i, 'NO_RESPONSE');
    }
  }
  maybeSummary(run);
  await save(run);
}

export function publicView(run) {
  return {
    run_id: run.id,
    rejected: run.rejected,
    errors: run.errors,
    done: !run.rejected && run.invites.every((i) => i.status !== 'PENDING'),
    invites: run.invites.map(view),
    outbox: run.outbox,
  };
}
