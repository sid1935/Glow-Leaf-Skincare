import { createRun, previewWorkbook, publicView } from '../lib/engine.js';
import { readBody, extractFile, route, send } from '../lib/http.js';

// POST /api/upload            -> validate and start outreach right away
// POST /api/upload?preview=1  -> dry run: validate and describe what would be sent, send and store nothing
export default route('POST', async (req, res) => {
  const buf = extractFile(await readBody(req), req.headers['content-type']);
  if (!buf?.length) return send(res, 400, { error: 'invalid_file', errors: ['No Excel file found in the upload.'] });
  if (new URL(req.url, 'http://x').searchParams.get('preview') === '1') return send(res, 200, previewWorkbook(buf));
  const run = await createRun(buf);
  send(res, run.rejected ? 400 : 200, { ...(run.rejected && { error: 'invalid_file' }), ...publicView(run) });
});
