// Reads creators' email replies from the Gmail inbox (IMAP) and feeds them into the same
// negotiation logic as POST /api/reply. Matches on the [INV-xxx] tag and the creator's own address.
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { get, set } from './store.js';
import { reply } from './engine.js';

const creds = () => ({ user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD });
export const inboxConfigured = () => !!(globalThis.__inboxMessages || (creds().user && creds().pass));

// Drop the quoted original and signatures' reply headers so only the creator's own words are classified.
export function stripQuoted(text = '') {
  const lines = String(text).replace(/\r/g, '').split('\n');
  const cut = lines.findIndex((l, n) =>
    /^>/.test(l) || /^-{2,}\s*(original message|forwarded)/i.test(l) || /^From:\s.+/.test(l) ||
    (/^On\b/.test(l) && (/wrote:\s*$/.test(l) || /wrote:\s*$/.test(lines[n + 1] ?? ''))));
  return (cut === -1 ? lines : lines.slice(0, cut)).join('\n').trim().slice(0, 1000);
}

async function fetchViaImap() {
  const { user, pass } = creds();
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user, pass }, logger: false });
  await client.connect();
  const out = [];
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const uids = (await client.search({ since: new Date(Date.now() - 3 * 864e5), subject: 'INV-' })) || [];
      for (const uid of uids.slice(-50)) {
        const msg = await client.fetchOne(uid, { source: true });
        const p = await simpleParser(msg.source);
        out.push({
          id: p.messageId, from: p.from?.value?.[0]?.address ?? '', subject: p.subject ?? '', text: p.text ?? '',
          own: !!p.headers.get('x-glowleaf-outbound'), auto: (p.headers.get('auto-submitted') ?? 'no') !== 'no',
        });
      }
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => {}); }
  return out;
}

export async function checkInbox() {
  if (!inboxConfigured()) return { configured: false };
  const lockAt = (await get('inbox:lock')) ?? 0;
  if (Date.now() - lockAt < 30000) return { configured: true, busy: true };
  await set('inbox:lock', Date.now());
  const out = { configured: true, checked: 0, processed: [], skipped: [] };
  try {
    const msgs = await (globalThis.__inboxMessages ? globalThis.__inboxMessages() : fetchViaImap());
    const seen = new Set((await get('inbox:seen')) ?? []);
    const fresh = msgs.filter((m) => m.id && !seen.has(m.id));
    fresh.forEach((m) => seen.add(m.id));
    await set('inbox:seen', [...seen].slice(-500)); // claim first: never process one message twice
    out.checked = fresh.length;
    for (const m of fresh) {
      const skip = (why) => out.skipped.push({ subject: m.subject.slice(0, 60), why });
      // Our subjects start with "[INV-…]"; a real reply starts with "Re:". This also catches mail sent before the header existed.
      if (m.own || /^\s*\[/.test(m.subject)) { skip('our own outgoing email'); continue; }
      if (m.auto) { skip('automatic reply'); continue; }
      const id = /\[([^\]]+)\]/.exec(m.subject)?.[1];
      const runId = id && (await get(`inv:${id}`));
      const run = runId && (await get(`run:${runId}`));
      const invite = run?.invites.find((i) => i.invite_id === id);
      if (!invite) { skip('no matching invitation'); continue; }
      if (invite.creator.email.toLowerCase() !== m.from.toLowerCase()) { skip('not sent from the creator\'s address'); continue; }
      const text = stripQuoted(m.text);
      if (!text) { skip('empty reply'); continue; }
      const r = await reply(run, id, text);
      out.processed.push({ invite_id: id, status: r.status, action: r.action ?? r.note });
    }
  } catch (e) {
    out.error = String(e.message).slice(0, 120);
  } finally {
    await set('inbox:lock', 0);
  }
  await set('inbox:last', { at: new Date().toISOString(), ms: Date.now(), checked: out.checked, processed: out.processed.length, error: out.error ?? null });
  return out;
}

// Used by the status poll: check at most once a minute, never let a slow mailbox hold the page up.
export async function maybeCheckInbox() {
  if (!inboxConfigured()) return;
  const last = await get('inbox:last');
  if (last && Date.now() - last.ms < 60000) return;
  await Promise.race([checkInbox(), new Promise((r) => setTimeout(r, 8000))]).catch(() => {});
}
