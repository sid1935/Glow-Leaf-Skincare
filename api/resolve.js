import { findRun, resolve, publicView } from '../lib/engine.js';
import { readJson, route, send } from '../lib/http.js';

// Manager's call on an escalated invite: { run_id?, invite_id, decision: "approve"|"decline", note? }
export default route('POST', async (req, res) => {
  const b = await readJson(req);
  if (!b?.invite_id) return send(res, 400, { error: 'bad_request', detail: 'JSON body needs invite_id and decision.' });
  const run = await findRun(b.run_id, b.invite_id);
  if (!run) return send(res, 404, { error: 'unknown_invite' });
  const { code, ...out } = await resolve(run, String(b.invite_id), b.decision, b.note);
  send(res, code, code === 200 ? { ...out, run: publicView(await findRun(run.id, null)) } : out);
});
