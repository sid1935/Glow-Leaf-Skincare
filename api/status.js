import { waitUntil } from '@vercel/functions';
import { findRun, tick, publicView, attachHtml } from '../lib/engine.js';
import { maybeCheckInbox } from '../lib/inbox.js';
import { route, send } from '../lib/http.js';

export default route('GET', async (req, res) => {
  const q = new URL(req.url, 'http://x').searchParams;
  let run = await findRun(q.get('run_id'), null);
  if (!run) return send(res, 404, { error: 'no_run' });
  // Lazy work, done whenever someone looks. The inbox check can take seconds, so it runs after the response is sent
  // (any reply it finds shows up on the next poll); reminder timers are quick and applied right away.
  if (!run.rejected && !run.demo && run.invites.some((i) => i.status === 'PENDING')) {
    const job = maybeCheckInbox().catch(() => {});
    try { waitUntil(job); } catch { /* not on Vercel: the promise simply runs on its own */ }
  }
  if (!run.rejected) run = await tick(run); // returns the fresh copy
  const view = publicView(run);
  send(res, 200, q.get('html') === '1' ? await attachHtml(view, run) : view);
});
