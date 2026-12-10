'use strict';

// Operator javoblari siqilgan holda (gzip/br/deflate) olinadi va ochiladi; hajm chegarasi ochilgan matnga qo'llanadi.
// Sabab (2026-12-10, tcpdump): Prestige/Selfie/Centrum/Malva serverga birinchi ~16–27 KB dan keyin paket yubormaydi —
// siqilgan javob 5–10 barobar kichik.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const { requestOnce } = require('../server/live/safe-http');

const BODY = '<table>' + Array.from({ length: 400 }, (_, i) => `<tr class="price_info"><td>Hotel ${i}</td><td>1415.38 USD</td></tr>`).join('') + '</table>';

function serve(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}
const get = (port, path, opts = {}) => requestOnce(new URL(`http://127.0.0.1:${port}${path}`), Object.assign({
  headers: {}, addresses: [{ address: '127.0.0.1', family: 4 }], timeoutMs: 5000, maxResponseBytes: 8 * 1024 * 1024
}, opts));

test('gzip, br va deflate javoblari ochiladi; so\'rovda Accept-Encoding bor', async () => {
  const seen = [];
  const { server, port } = await serve((req, res) => {
    seen.push(req.headers['accept-encoding']);
    const enc = req.url.slice(1);
    const data = enc === 'gzip' ? zlib.gzipSync(BODY) : enc === 'br' ? zlib.brotliCompressSync(BODY) : enc === 'deflate' ? zlib.deflateSync(BODY) : Buffer.from(BODY);
    res.writeHead(200, Object.assign({ 'content-type': 'text/html' }, enc === 'plain' ? {} : { 'content-encoding': enc }));
    res.end(data);
  });
  try {
    for (const enc of ['gzip', 'br', 'deflate', 'plain']) {
      const r = await get(port, '/' + enc);
      assert.equal(await r.text(), BODY, enc + ' — matn aynan');
    }
    assert.ok(seen.every(v => /gzip/.test(v) && /br/.test(v)), 'brauzerdagidek siqilgan javob so\'raladi');
    assert.ok(zlib.gzipSync(BODY).length * 5 < Buffer.byteLength(BODY), 'siqilgan javob ancha kichik');
  } finally { server.close(); }
});

test('hajm chegarasi ochilgan matnga qo\'llanadi (siqilgan "bomba" xotirani to\'ldirmaydi); buzuq gzip — xato', async () => {
  const { server, port } = await serve((req, res) => {
    if (req.url === '/bomb') { res.writeHead(200, { 'content-encoding': 'gzip' }); res.end(zlib.gzipSync(Buffer.alloc(4 * 1024 * 1024, 65))); return; }
    res.writeHead(200, { 'content-encoding': 'gzip' }); res.end(Buffer.from('not gzip at all'));
  });
  try {
    await assert.rejects(get(port, '/bomb', { maxResponseBytes: 1024 * 1024 }), e => e.code === 'LIVE_RESPONSE_TOO_LARGE');
    await assert.rejects(get(port, '/broken'), e => !!e.code);
  } finally { server.close(); }
});

test('chaqiruvchi o\'z Accept-Encoding sarlavhasini bersa — o\'zgartirilmaydi', async () => {
  let got;
  const { server, port } = await serve((req, res) => { got = req.headers['accept-encoding']; res.end('ok'); });
  try {
    const r = await get(port, '/', { headers: { 'accept-encoding': 'identity' } });
    assert.equal(await r.text(), 'ok');
    assert.equal(got, 'identity');
  } finally { server.close(); }
});
