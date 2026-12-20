'use strict';

// Agentlik kengaytmasi API'si (server/agent-api.js): bog'lash kodi, long-poll vazifa, natija, holat.
// Haqiqiy agent-ko'prik bilan, lekin soxta req/res/accounts bilan — tarmoqqa chiqmaydi.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgentBridge } = require('../server/agent-bridge');
const { createAgentApi } = require('../server/agent-api');

function harness(opts = {}) {
  const bridge = createAgentBridge({ pollMs: 20 });   // bo'sh long-poll tez qaytsin
  const accounts = { agencyOf: (req) => req._agency || null };
  const sendJson = (res, status, obj) => { res.status = status; res.body = obj; return res; };
  // Haqiqiy readBody kabi: max chegaradan oshsa 413 (server.js shunday qiladi) — katta natijalarni tekshirish uchun
  const readBody = async (req, max) => {
    const b = req._body == null ? '' : req._body;
    if (max && b.length > max) { const e = new Error('too large'); e.status = 413; throw e; }
    return b;
  };
  const api = createAgentApi({ bridge, accounts, sendJson, readBody, allowedOrigins: opts.allowedOrigins });
  return { bridge, api };
}
const call = async (api, method, pathname, { agency, body } = {}) => {
  const req = { method, _agency: agency || null, _body: body == null ? undefined : JSON.stringify(body) };
  const res = {};
  await api.handle(req, res, pathname);
  return res;
};

test('agent-api: pairing code needs login, pair returns a token for that agency', async () => {
  const { api } = harness();
  const anon = await call(api, 'POST', '/api/agency/agent/code');
  assert.strictEqual(anon.status, 401);

  const made = await call(api, 'POST', '/api/agency/agent/code', { agency: { id: 'A1' } });
  assert.strictEqual(made.status, 200);
  assert.match(String(made.body.code), /^\d{6}$/);
  assert.ok(made.body.ttl > 0);

  const paired = await call(api, 'POST', '/api/agent/pair', { body: { code: made.body.code } });
  assert.strictEqual(paired.status, 200);
  assert.strictEqual(paired.body.agencyId, 'A1');
  assert.match(paired.body.token, /^[a-f0-9]{64}$/);

  // Kod bir martalik — ikkinchi marta ishlamaydi
  const again = await call(api, 'POST', '/api/agent/pair', { body: { code: made.body.code } });
  assert.strictEqual(again.status, 400);
});

test('agent-api: bad / missing token is rejected', async () => {
  const { api } = harness();
  const bad = await call(api, 'POST', '/api/agent/jobs', { body: { token: 'nope' } });
  assert.strictEqual(bad.status, 401);
  const none = await call(api, 'POST', '/api/agent/result', { body: {} });
  assert.strictEqual(none.status, 401);
});

test('agent-api: status reflects connection; empty job poll returns []', async () => {
  const { bridge, api } = harness();
  const code = bridge.issueCode('A2').code;
  const token = bridge.pair(code).token;

  let st = await call(api, 'GET', '/api/agency/agent/status', { agency: { id: 'A2' } });
  assert.strictEqual(st.status, 200);
  assert.strictEqual(st.body.connected, false, 'hali so\'rov olib ketmagan');

  const jobs = await call(api, 'POST', '/api/agent/jobs', { body: { token } });
  assert.strictEqual(jobs.status, 200);
  assert.deepStrictEqual(jobs.body.jobs, []);

  st = await call(api, 'GET', '/api/agency/agent/status', { agency: { id: 'A2' } });
  assert.strictEqual(st.body.connected, true, 'long-poll lastSeen qo\'ydi');
});

test('agent-api: full round trip — server so\'rovi kengaytmadan o\'tadi', async () => {
  const { bridge, api } = harness();
  const token = bridge.pair(bridge.issueCode('A3').code).token;
  // kengaytma bir marta ulanadi (lastSeen)
  await call(api, 'POST', '/api/agent/jobs', { body: { token } });

  // server tomoni operatorga so'rov qo'yadi
  const pending = bridge.remoteFetch('A3', { url: 'https://op.example/search_tour', method: 'GET' });
  // kengaytma vazifani oladi
  const got = await call(api, 'POST', '/api/agent/jobs', { body: { token } });
  assert.strictEqual(got.body.jobs.length, 1);
  const job = got.body.jobs[0];
  assert.strictEqual(job.url, 'https://op.example/search_tour');

  // kengaytma brauzerda olib, natijani qaytaradi
  const delivered = await call(api, 'POST', '/api/agent/result', {
    body: { token, id: job.id, result: { status: 200, body: '<html>paket</html>' } }
  });
  assert.strictEqual(delivered.status, 200);

  const r = await pending;
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body, '<html>paket</html>');
});

test('agent-api: katta operator natijasi (64 KB dan katta) qabul qilinadi', async () => {
  // Regressiya: oldin /api/agent/result 64 KB bilan o'qilardi — 70 KB+ operator sahifasi 413 bo'lib yiqilardi.
  const { bridge, api } = harness();
  const token = bridge.pair(bridge.issueCode('A9').code).token;
  await call(api, 'POST', '/api/agent/jobs', { body: { token } });
  const pending = bridge.remoteFetch('A9', { url: 'https://op.example/search_tour', method: 'GET' });
  const got = await call(api, 'POST', '/api/agent/jobs', { body: { token } });
  const job = got.body.jobs[0];

  const bigBody = '<html>' + 'x'.repeat(200 * 1024) + '</html>';   // ~200 KB
  const delivered = await call(api, 'POST', '/api/agent/result', {
    body: { token, id: job.id, result: { status: 200, body: bigBody } }
  });
  assert.strictEqual(delivered.status, 200);
  const r = await pending;
  assert.strictEqual(r.body.length, bigBody.length);
});

test('agent-api: config returns only the agency\'s connected operator origins', async () => {
  const { bridge, api } = harness({
    allowedOrigins: (agencyId) => agencyId === 'A5' ? ['https://kompas.example', 'https://pegas.example'] : []
  });
  const token = bridge.pair(bridge.issueCode('A5').code).token;
  const cfg = await call(api, 'POST', '/api/agent/config', { body: { token } });
  assert.strictEqual(cfg.status, 200);
  assert.deepStrictEqual(cfg.body.origins, ['https://kompas.example', 'https://pegas.example']);

  const bad = await call(api, 'POST', '/api/agent/config', { body: { token: 'x'.repeat(64) } });
  assert.strictEqual(bad.status, 401);
});

test('agent-api: delivering an unknown job id is rejected', async () => {
  const { bridge, api } = harness();
  const token = bridge.pair(bridge.issueCode('A4').code).token;
  const bad = await call(api, 'POST', '/api/agent/result', { body: { token, id: 'deadbeef', result: { status: 200, body: '' } } });
  assert.strictEqual(bad.status, 400);
});
