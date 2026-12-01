import { checkInbox, inboxConfigured } from '../lib/inbox.js';
import { get } from '../lib/store.js';
import { send } from '../lib/http.js';

// GET  -> is inbox reading on, and when did it last run
// POST -> check the inbox now and process any creator replies
export default async (req, res) => {
  try {
    if (req.method === 'POST') return send(res, 200, await checkInbox());
    if (req.method === 'GET') return send(res, 200, { configured: inboxConfigured(), last: (await get('inbox:last')) ?? null });
    res.setHeader('allow', 'GET, POST');
    send(res, 405, { error: 'use GET or POST' });
  } catch (e) { send(res, 500, { error: 'internal_error', detail: String(e?.message ?? e) }); }
};
