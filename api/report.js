import { findRun, sendReport, publicView } from '../lib/engine.js';
import { readJson, route, send } from '../lib/http.js';

// Email the run's report: { run_id?, to, subject?, message? }
export default route('POST', async (req, res) => {
  const b = (await readJson(req)) ?? {};
  const run = await findRun(b.run_id, null);
  if (!run) return send(res, 404, { error: 'No run to report on. Upload a roster first.' });
  const { code, ...out } = await sendReport(run, b);
  send(res, code, code === 200 ? { ...out, run: publicView(await findRun(run.id, null)) } : out);
});
