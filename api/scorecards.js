import { scorecards } from '../lib/engine.js';
import { route, send } from '../lib/http.js';

// GET /api/scorecards          -> creators ranked from past real runs
// GET /api/scorecards?sample=1 -> the same, computed from the sample campaign
export default route('GET', async (req, res) => {
  const sample = new URL(req.url, 'http://x').searchParams.get('sample') === '1';
  send(res, 200, { sample, creators: await scorecards({ sample }) });
});
