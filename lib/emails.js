// Email templates: every email has a subject, header, body and footer, as HTML plus a matching plain-text version.
// Copy follows the Glowleaf brief: a direct-to-consumer skincare brand in Mumbai that runs creator campaigns with
// small groups of micro-creators; standard fee first; exclusivity / ad reuse is the brand manager's call;
// one clarification, one reminder, and "don't email me" is always honoured.
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const inr = (n) => '₹' + Number(n).toLocaleString('en-IN');
const first = (n) => String(n ?? '').trim().split(/\s+/)[0] || 'there';
const FONT = "'Urbanist','Segoe UI',Helvetica,Arial,sans-serif";
const APP = process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '';

// blocks: {p} | {rows, title} | {steps, title} | {box, items} | {quote, label} | {lines}
export function render({ subject, preheader, eyebrow, heading, blocks, ref, internal = false }) {
  const html = [], text = [`GLOWLEAF  |  ${eyebrow.toUpperCase()}`, '='.repeat(40), heading, ''];
  const row = (inner, pad = '8px 32px') => html.push(`<tr><td style="padding:${pad};">${inner}</td></tr>`);
  for (const b of blocks) {
    if (b.p != null) {
      row(`<p style="margin:0;font-size:16px;line-height:1.65;color:#2b3036;white-space:pre-line;">${esc(b.p)}</p>`);
      text.push(b.p, '');
    } else if (b.rows) {
      row(`${b.title ? `<p style="margin:12px 0 8px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#8a9199;font-weight:700;">${esc(b.title)}</p>` : ''}
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #e2ebf0;border-radius:16px;">${b.rows.map(([k, v, big], n) =>
        `<tr><td style="padding:12px 18px;${n ? 'border-top:1px solid #eef3f6;' : ''}font-size:14px;color:#8a9199;width:38%;vertical-align:top;">${esc(k)}</td><td style="padding:12px 18px;${n ? 'border-top:1px solid #eef3f6;' : ''}font-size:${big ? 20 : 15}px;font-weight:${big ? 700 : 600};color:#171a1c;">${esc(v)}</td></tr>`).join('')}</table>`);
      text.push(b.title ? `${b.title}:` : '', ...b.rows.map(([k, v]) => `  ${k}: ${v}`), '');
    } else if (b.steps) {
      row(`<p style="margin:12px 0 8px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#8a9199;font-weight:700;">${esc(b.title)}</p>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${b.steps.map((s, n) =>
        `<tr><td style="vertical-align:top;width:34px;padding:5px 0;"><span style="display:inline-block;width:24px;height:24px;line-height:24px;border-radius:50%;background:#f4a91b;color:#2a1d00;text-align:center;font-size:13px;font-weight:700;">${n + 1}</span></td><td style="padding:5px 0;font-size:15px;line-height:1.55;color:#2b3036;">${esc(s)}</td></tr>`).join('')}</table>`);
      text.push(`${b.title}:`, ...b.steps.map((s, n) => `  ${n + 1}. ${s}`), '');
    } else if (b.items) {
      row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff7de;border-left:4px solid #f4a91b;border-radius:12px;"><tr><td style="padding:14px 18px;">
        <p style="margin:0 0 6px;font-size:14px;font-weight:700;color:#171a1c;">${esc(b.box)}</p>${b.items.map((s) =>
        `<p style="margin:4px 0;font-size:14px;line-height:1.55;color:#4a4220;">&bull;&nbsp;${esc(s)}</p>`).join('')}</td></tr></table>`, '10px 32px');
      text.push(`${b.box}:`, ...b.items.map((s) => `  - ${s}`), '');
    } else if (b.quote != null) {
      row(`<p style="margin:12px 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#8a9199;font-weight:700;">${esc(b.label)}</p>
        <div style="background:#eef4f7;border-radius:14px;padding:14px 18px;font-size:15px;line-height:1.6;color:#2b3036;font-style:italic;white-space:pre-wrap;">${esc(b.quote)}</div>`);
      text.push(`${b.label}:`, ...String(b.quote).split('\n').map((l) => `  > ${l}`), '');
    } else if (b.lines) {
      row(`<div style="background:#ffffff;border:1px solid #e2ebf0;border-radius:14px;padding:12px 16px;font-family:Consolas,Menlo,monospace;font-size:13px;line-height:1.7;color:#171a1c;white-space:pre-wrap;">${esc(b.lines.join('\n'))}</div>`);
      text.push(...b.lines, '');
    }
  }
  const foot = internal
    ? ['Sent by the Glowleaf creator outreach system.', ref ? `Reference: ${ref}` : '']
    : ['Glowleaf  |  Direct-to-consumer skincare  |  Mumbai, India', ref ? `Reference: ${ref}` : '',
       'Just reply to this email to answer us. If you would rather not hear from us again, reply "please don\'t email me" and we will stop right away.',
       'You are receiving this because Glowleaf would like to collaborate with you on a creator campaign.'];
  text.push('-'.repeat(40), ...foot.filter(Boolean));
  const doc = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffe88f;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffe88f;"><tr><td align="center" style="padding:26px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#f9fcfe;border-radius:26px;overflow:hidden;font-family:${FONT};">
<tr><td style="background-color:#f4b73a;background-image:linear-gradient(135deg,#ffe27a,#f4a91b);padding:22px 32px;">
  <table role="presentation" cellpadding="0" cellspacing="0"><tr>
    <td style="vertical-align:middle;"><span style="display:inline-block;width:38px;height:38px;line-height:38px;border-radius:50%;background:#171a1c;color:#ffffff;text-align:center;font-size:17px;font-weight:700;">G</span></td>
    <td style="vertical-align:middle;padding-left:12px;"><div style="font-size:21px;font-weight:700;color:#171a1c;line-height:1.1;">Glowleaf</div><div style="font-size:12px;color:#5b4a14;letter-spacing:.06em;text-transform:uppercase;">${esc(eyebrow)}</div></td>
  </tr></table></td></tr>
<tr><td style="padding:30px 32px 6px;"><h1 style="margin:0;font-size:28px;line-height:1.2;color:#171a1c;font-weight:700;letter-spacing:-.01em;">${esc(heading)}</h1></td></tr>
${html.join('\n')}
<tr><td style="padding:22px 32px 30px;background:#eef4f7;margin-top:18px;">
  ${foot.filter(Boolean).map((l, n) => `<p style="margin:${n ? 8 : 0}px 0 0;font-size:${n ? 12 : 13}px;line-height:1.6;color:${n ? '#8a9199' : '#4a525a'};${n ? '' : 'font-weight:700;'}">${esc(l)}</p>`).join('')}
</td></tr></table></td></tr></table></body></html>`;
  return { subject, text: text.join('\n'), html: doc };
}

// ---------- creator emails ----------
const tag = (i) => `[${i.invite_id}]`;
const deal = (i, fee, title = 'Your invitation') => ({ title, rows: [
  ['Campaign', i.campaign], ['What we would love', i.deliverables], ['Post by', i.deadline], ['Fee', inr(fee), true]] });
const sign = [{ p: 'Warmly,' }, { p: 'The Glowleaf Creator Team' }];
const ask = (i, fee) => ({ box: 'Easy ways to reply', items: [`"Yes, ${inr(fee)} works for me."`, `"Could you do ${inr(Math.round(fee * 1.2 / 500) * 500)}?"`, '"I would also like to talk about reusing the content in ads."'] });

export const offer = (i) => render({
  subject: `${tag(i)} Collaboration offer: ${i.campaign} - ${inr(i.offer)}`,
  preheader: `${inr(i.offer)} for ${i.deliverables}, posted by ${i.deadline}. Reply yes to lock it in.`,
  eyebrow: 'Paid collaboration', heading: `Let's create something together, ${first(i.creator.name)}`, ref: `${i.invite_id} | ${i.campaign}`,
  blocks: [
    { p: `Hi ${first(i.creator.name)},` },
    { p: `We're Glowleaf, a direct-to-consumer skincare brand based in Mumbai. Each campaign we work with a small group of micro-creators, and we would love you to be part of our next launch: ${i.campaign}.` },
    ...(i.creator.niche ? [{ p: `We reached out because your ${i.creator.niche.toLowerCase()} content fits this launch well.` }] : []),
    deal(i, i.offer),
    { title: 'What happens next', steps: ['Reply to this email with a clear yes to confirm the fee above, or tell us the fee you have in mind.', 'We confirm everything in writing as soon as you reply.', `Create and post by ${i.deadline}. Our brand manager is on hand if you need anything.`] },
    { box: 'Good to know', items: [
      'If you would like a different fee, just tell us the number and we will come back to you.',
      'Anything beyond this brief, such as exclusivity or reusing your content in ads, is decided by our brand manager personally. Mention it and we will pass it on.',
      'If this one is not for you, no reply is needed. We send one gentle reminder and then leave you be.'] },
    ask(i, i.offer), ...sign],
});

export const counter = (i) => render({
  subject: `${tag(i)} Updated offer: ${i.campaign} - ${inr(i.offer)}`,
  preheader: `We can go up to ${inr(i.offer)}. This is the highest we can offer for ${i.campaign}.`,
  eyebrow: 'Updated offer', heading: `Here's our best offer, ${first(i.creator.name)}`, ref: `${i.invite_id} | ${i.campaign}`,
  blocks: [
    { p: `Hi ${first(i.creator.name)},` },
    { p: `Thank you for coming back to us. We took another look and we can go up to ${inr(i.offer)} for ${i.campaign}. This is the highest we can offer for this campaign.` },
    deal(i, i.offer, 'Updated invitation'),
    { title: 'What happens next', steps: [`Reply with a clear yes to lock in ${inr(i.offer)}.`, 'We confirm in writing right away.', `Post by ${i.deadline}.`] },
    { box: 'Easy ways to reply', items: [`"Yes, ${inr(i.offer)} works."`, '"Thanks, but I will pass this time."'] }, ...sign],
});

export const clarify = (i) => render({
  subject: `${tag(i)} Quick question: ${i.campaign}`,
  preheader: `Could you reply with a clear yes to ${inr(i.offer)}, or the fee you'd like?`,
  eyebrow: 'Quick question', heading: `One quick question, ${first(i.creator.name)}`, ref: `${i.invite_id} | ${i.campaign}`,
  blocks: [
    { p: `Hi ${first(i.creator.name)},` },
    { p: `Thanks for your reply. We want to get this exactly right, and we were not quite sure what you meant. Could you tell us in one line whether the offer below works for you?` },
    { rows: [['Campaign', i.campaign], ['Current offer', inr(i.offer), true]] },
    ask(i, i.offer),
    { p: 'If we do not get a clear answer, we will take it that this one is not for you, and that is completely fine.' }, ...sign],
});

export const confirmed = (i, fee) => render({
  subject: `${tag(i)} Confirmed: ${i.campaign} at ${inr(fee)}`,
  preheader: `You're confirmed for ${i.campaign} at ${inr(fee)}. Post by ${i.deadline}.`,
  eyebrow: 'Deal confirmed', heading: `You're confirmed, ${first(i.creator.name)}!`, ref: `${i.invite_id} | ${i.campaign}`,
  blocks: [
    { p: `Hi ${first(i.creator.name)},` },
    { p: `Wonderful, we're delighted to have you on ${i.campaign}. Here is your deal in writing. Please keep this email for your records.` },
    { title: 'Your confirmed deal', rows: [['Campaign', i.campaign], ['Deliverables', i.deliverables], ['Agreed fee', inr(fee), true], ['Post by', i.deadline]] },
    { title: "What's next", steps: ['Keep this email as your written confirmation of the fee.', 'Our brand manager will follow up if we need anything else from you.', `Post by ${i.deadline}.`] },
    { p: "We can't wait to see what you create." }, ...sign],
});

export const declineAck = (i) => render({
  subject: `${tag(i)} Thanks for letting us know: ${i.campaign}`,
  preheader: 'No problem at all. We would be glad to work together another time.',
  eyebrow: 'Thank you', heading: 'Thanks for getting back to us', ref: `${i.invite_id} | ${i.campaign}`,
  blocks: [{ p: `Hi ${first(i.creator.name)},` }, { p: `No problem at all, and thank you for letting us know about ${i.campaign}. We would be glad to work with you on a future campaign.` }, ...sign],
});

export const feeNo = (i) => render({
  subject: `${tag(i)} Thank you: ${i.campaign}`,
  preheader: `${inr(i.max)} is the most we can offer for this campaign.`,
  eyebrow: 'Thank you', heading: 'Thanks for talking it through', ref: `${i.invite_id} | ${i.campaign}`,
  blocks: [{ p: `Hi ${first(i.creator.name)},` },
    { p: `We really appreciate you considering ${i.campaign}. ${inr(i.max)} is the most we can offer for this campaign, so we will have to pass this time.` },
    { p: 'We hope we can work together on a future launch.' }, ...sign],
});

export const unclearClose = (i) => render({
  subject: `${tag(i)} Closing this invitation: ${i.campaign}`,
  preheader: 'We could not confirm a deal, so we are closing this invitation for now.',
  eyebrow: 'Invitation closed', heading: 'We are closing this one for now', ref: `${i.invite_id} | ${i.campaign}`,
  blocks: [{ p: `Hi ${first(i.creator.name)},` },
    { p: `We were not able to confirm a deal for ${i.campaign}, so we are closing the invitation for now. Thank you for your time, and we hope to work together on a future campaign.` }, ...sign],
});

export const hold = (i, message) => render({
  subject: `${tag(i)} We've passed your request to our team: ${i.campaign}`,
  preheader: 'Our brand manager will get back to you directly. Nothing has been agreed or declined yet.',
  eyebrow: 'Request received', heading: 'We have passed this to our brand manager', ref: `${i.invite_id} | ${i.campaign}`,
  blocks: [{ p: `Hi ${first(i.creator.name)},` },
    { p: `Thanks for your reply. You asked for something beyond the brief for ${i.campaign}, for example exclusivity or reusing your content in ads. Those are decisions our brand manager makes personally, so we have passed your request straight to them.` },
    { quote: String(message).slice(0, 400), label: 'What you told us' },
    { box: 'What this means', items: ['We have not agreed to or declined anything yet.', 'Our brand manager will get back to you directly.'] }, ...sign],
});

export const reminder = (i) => render({
  subject: `${tag(i)} Reminder: ${i.campaign} - ${inr(i.offer)}`,
  preheader: `Just checking in on our offer of ${inr(i.offer)} for ${i.campaign}.`,
  eyebrow: 'Friendly reminder', heading: `Just checking in, ${first(i.creator.name)}`, ref: `${i.invite_id} | ${i.campaign}`,
  blocks: [{ p: `Hi ${first(i.creator.name)},` },
    { p: `We sent you an invitation to collaborate on ${i.campaign} and have not heard back yet. No pressure at all, we just did not want it to slip past you.` },
    deal(i, i.offer), ask(i, i.offer),
    { p: 'This is our only reminder. If it is not for you, there is nothing you need to do.' }, ...sign],
});

export const resolution = (i, decision, note) => render({
  subject: `${tag(i)} Update on your request: ${i.campaign}`,
  preheader: decision === 'approve' ? 'Good news: our brand manager approved your request.' : 'An update from our brand manager on your request.',
  eyebrow: 'Update on your request', heading: decision === 'approve' ? 'Good news, your request is approved' : 'An update on your request', ref: `${i.invite_id} | ${i.campaign}`,
  blocks: [{ p: `Hi ${first(i.creator.name)},` },
    { p: decision === 'approve' ? 'Our brand manager has reviewed your request and approved it. They will contact you directly to finalise the details.' : "Thank you for asking. Unfortunately we can't accommodate that request for this campaign." },
    ...(note ? [{ quote: note, label: 'A note from our brand manager' }] : []), ...sign],
});

// A personal note written by the manager on the Email clients page.
export const manual = (i, subject, message) => render({
  subject, preheader: String(message).replace(/\s+/g, ' ').slice(0, 100),
  eyebrow: 'A note from Glowleaf', heading: `A note for you, ${first(i.creator.name)}`, ref: `${i.invite_id} | ${i.campaign}`,
  blocks: [{ p: `Hi ${first(i.creator.name)},` },
    ...String(message).split(/\n{2,}/).map((p) => ({ p: p.trim() })).filter((b) => b.p),
    { title: 'Your campaign', rows: [['Campaign', i.campaign], ['Deliverables', i.deliverables], ['Post by', i.deadline]] }, ...sign],
});

// ---------- manager emails ----------
export const escalation = (i, reason, message) => render({
  subject: `ESCALATION [${i.invite_id}]`, // fixed by the brief
  preheader: `${i.creator.name} needs your decision on ${i.invite_id}: ${reason}`,
  eyebrow: 'Needs your decision', heading: `${i.creator.name} needs your decision`, ref: `${i.invite_id} | ${i.campaign}`, internal: true,
  blocks: [
    { p: `${i.creator.name} replied to ${i.invite_id} with something only you can decide.` },
    { title: 'The invitation', rows: [['Invite', i.invite_id], ['Creator', `${i.creator.name} <${i.creator.email}>`], ['Campaign', i.campaign], ['Current offer', inr(i.offer)], ['Max approved', inr(i.max)], ['Why escalated', reason]] },
    { quote: String(message).slice(0, 1000), label: 'Their message' },
    { title: 'What to do', steps: [APP ? `Open the dashboard (${APP}) and go to the Escalations tab.` : 'Open the dashboard and go to the Escalations tab.', 'Approve or decline. The creator is told your decision automatically.'] }],
});

export const reportHtml = ({ message, run, lines, totals, waiting }) => render({
  subject: 'Creator outreach report', preheader: totals.join(' | '),
  eyebrow: 'Campaign report', heading: 'Campaign report', ref: `run ${run}`, internal: true,
  blocks: [...(message ? [{ p: message }] : []), { lines }, { title: 'Totals', rows: totals.map((t) => t.split(': ')) },
    ...(waiting.length ? [{ box: 'Waiting for your decision', items: waiting }] : [])],
}).html;
