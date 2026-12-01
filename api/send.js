import { findRun, sendMessage, previewMessage, publicView } from '../lib/engine.js';
import { readJson, route, send } from '../lib/http.js';

// Personal email to one creator of a campaign: { run_id?, invite_id, subject?, message, preview? }
// preview:true returns the rendered email and sends nothing.
export default route('POST', async (req, res) => {
  const b = (await readJson(req)) ?? {};
  const run = await findRun(b.run_id, null);
  if (!run) return send(res, 404, { error: 'There is no campaign to email from. Upload a roster first.' });
  if (b.preview) { const { code, ...out } = await previewMessage(run, b); return send(res, code, out); }
  const { code, ...out } = await sendMessage(run, b);
  send(res, code, code === 200 ? { ...out, run: publicView(await findRun(run.id, null)) } : out);
});
