import { demo, cachedDemo, publicView } from '../lib/engine.js';
import { send } from '../lib/http.js';

// GET  -> the sample campaign, already played out (cached, so opening the site writes nothing new)
// POST -> play the sample campaign again from scratch
// Sample runs never send email and never take over a real run's "latest" or invite lookup.
export default async (req, res) => {
  try {
    if (req.method === 'GET') {
      // The sample campaign never changes, so let Vercel's edge serve it instantly; refresh it quietly in the background.
      res.setHeader('cache-control', 'public, s-maxage=300, stale-while-revalidate=86400');
      return send(res, 200, publicView(await cachedDemo()));
    }
    if (req.method === 'POST') return send(res, 200, publicView(await demo()));
    res.setHeader('allow', 'GET, POST');
    send(res, 405, { error: 'use GET or POST' });
  } catch (e) { send(res, 500, { error: 'internal_error', detail: String(e?.message ?? e) }); }
};
