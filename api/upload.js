import { createRun, publicView } from '../lib/engine.js';
import { readBody, extractFile, route, send } from '../lib/http.js';

export default route('POST', async (req, res) => {
  const buf = extractFile(await readBody(req), req.headers['content-type']);
  if (!buf?.length) return send(res, 400, { error: 'invalid_file', errors: ['No Excel file found in the upload.'] });
  const run = await createRun(buf);
  send(res, run.rejected ? 400 : 200, { ...(run.rejected && { error: 'invalid_file' }), ...publicView(run) });
});
