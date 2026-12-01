import { findRun, toCsv } from '../lib/engine.js';
import { route, send } from '../lib/http.js';

export default route('GET', async (req, res) => {
  const run = await findRun(new URL(req.url, 'http://x').searchParams.get('run_id'), null);
  if (!run || run.rejected) return send(res, 404, { error: 'no_run' });
  res.statusCode = 200;
  res.setHeader('content-type', 'text/csv; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="glowleaf-${run.id.slice(0, 8)}.csv"`);
  res.end(toCsv(run));
});
