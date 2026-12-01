import { findRun, tick, publicView } from '../lib/engine.js';
import { readJson, route, send } from '../lib/http.js';

// force:true skips the waiting time: next call sends the reminder, the call after marks NO_RESPONSE.
export default route('POST', async (req, res) => {
  const b = (await readJson(req)) ?? {};
  const run = await findRun(b.run_id, null);
  if (!run) return send(res, 404, { error: 'no_run' });
  let fresh = run;
  if (!run.rejected) fresh = await tick(run, b.force === true || b.force === 'true');
  send(res, 200, publicView(fresh));
});
