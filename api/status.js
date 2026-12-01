import { findRun, tick, publicView } from '../lib/engine.js';
import { route, send } from '../lib/http.js';

export default route('GET', async (req, res) => {
  const q = new URL(req.url, 'http://x').searchParams;
  const run = await findRun(q.get('run_id'), null);
  if (!run) return send(res, 404, { error: 'no_run' });
  if (!run.rejected) await tick(run); // lazy timers: reminders / no-response are applied whenever someone looks
  send(res, 200, publicView(run));
});
