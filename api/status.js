import { findRun, tick, publicView, attachHtml } from '../lib/engine.js';
import { maybeCheckInbox } from '../lib/inbox.js';
import { route, send } from '../lib/http.js';

export default route('GET', async (req, res) => {
  const q = new URL(req.url, 'http://x').searchParams;
  let run = await findRun(q.get('run_id'), null);
  if (!run) return send(res, 404, { error: 'no_run' });
  // Lazy work, done whenever someone looks: pick up email replies (at most once a minute), then apply reminder timers.
  if (!run.rejected && !run.demo && run.invites.some((i) => i.status === 'PENDING')) {
    await maybeCheckInbox();
    run = await findRun(run.id, null); // a reply may have just been processed
  }
  if (!run.rejected) run = await tick(run); // returns the fresh copy
  const view = publicView(run);
  send(res, 200, q.get('html') === '1' ? await attachHtml(view, run) : view);
});
