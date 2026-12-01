import { findRun, reply } from '../lib/engine.js';
import { readJson, route, send } from '../lib/http.js';

export default route('POST', async (req, res) => {
  const b = await readJson(req);
  const text = b && (b.body ?? b.message ?? b.reply ?? b.text);
  if (!b || !b.invite_id || typeof text !== 'string' || !text.trim()) {
    return send(res, 400, { error: 'bad_request', detail: 'JSON body needs invite_id and a non-empty body (reply text).' });
  }
  const run = await findRun(b.run_id, b.invite_id);
  const out = run && (await reply(run, String(b.invite_id), text));
  if (!out) return send(res, 404, { error: 'unknown_invite', invite_id: b.invite_id });
  send(res, 200, { run_id: run.id, ...out });
});
