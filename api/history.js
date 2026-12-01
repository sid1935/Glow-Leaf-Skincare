import { history } from '../lib/engine.js';
import { route, send } from '../lib/http.js';

// GET /api/history            -> past runs
// GET /api/history?creator=C1 -> that creator's invites across runs
export default route('GET', async (req, res) => {
  const creator = new URL(req.url, 'http://x').searchParams.get('creator');
  send(res, 200, await history(creator || null));
});
