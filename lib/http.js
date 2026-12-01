export async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

export async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { return null; }
}

// Pulls the first uploaded file out of a multipart body (or the raw body / JSON base64 as fallbacks).
export function extractFile(buf, contentType = '') {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (m) {
    const sep = Buffer.from('--' + (m[1] || m[2]));
    let pos = buf.indexOf(sep);
    while (pos !== -1) {
      const start = pos + sep.length;
      const next = buf.indexOf(sep, start);
      if (next === -1) break;
      const part = buf.subarray(start, next);
      const split = part.indexOf('\r\n\r\n');
      if (split !== -1 && /filename=/i.test(part.subarray(0, split).toString('latin1'))) {
        return part.subarray(split + 4, part.length - 2); // drop trailing CRLF
      }
      pos = next;
    }
    return null;
  }
  if (/json/i.test(contentType)) {
    try { const b = JSON.parse(buf.toString('utf8')).file_base64; return b ? Buffer.from(b, 'base64') : null; } catch { return null; }
  }
  return buf;
}

export const send = (res, code, obj) => {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(obj));
};

export const route = (method, fn) => async (req, res) => {
  if (req.method !== method) { res.setHeader('allow', method); return send(res, 405, { error: `use ${method}` }); }
  try { await fn(req, res); } catch (e) {
    if (/^busy:/.test(String(e?.message))) { res.setHeader('retry-after', '2'); return send(res, 503, { error: 'busy', detail: 'Many requests at once; please retry in a moment.' }); }
    send(res, 500, { error: 'internal_error', detail: String(e?.message ?? e) });
  }
};
