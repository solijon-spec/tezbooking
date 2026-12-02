'use strict';

// Tur firma admin paneli (/admin → server/agency-panel.js) va owner panel "Muammolar" (server/admin.js → agencyProblems)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createAccounts } = require('../server/accounts');
const { createOperatorLinks } = require('../server/operators');
const { createSecretBox } = require('../server/secret-box');
const { createAgencyPanelApi, CHECKS_PER_WINDOW } = require('../server/agency-panel');
const { agencyProblems } = require('../server/admin');

const SECRET = 'Kabinet-Parol-7';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tezbooking-panel-'));
  const db = require('../server/db').open(path.join(dir, 'p.db'));
  t.after(() => { try { db.raw.close(); } catch (e) { /* yopilgan */ } fs.rmSync(dir, { recursive: true, force: true }); });
  const sendJson = (res, status, body) => { res.status = status; res.body = body; };
  const readBody = (req) => Promise.resolve(req.body || '');
  const accounts = createAccounts({ db, sendJson, readBody });
  const live = { OPERATORS: [{ id: 'kompas', name: 'Kompas Tour', search: 'https://a.example/search_tour' }], forgetAgency: () => {} };
  const verified = [];
  const operators = createOperatorLinks({
    db, box: createSecretBox({ key: crypto.randomBytes(32) }), live, accounts,
    verify: async (op, creds) => { verified.push(creds.login); return creds.password === SECRET ? { ok: true } : { ok: false, error: 'auth_failed' }; }
  });
  const panel = createAgencyPanelApi({ accounts, operators, sendJson, readBody, bot: () => 'tezbooking_bot', paymentMode: 'manual' });
  const a = accounts.createAgency({ name: 'Sayyoh', login: 'sayyoh', password: 'Sayyoh-123' }, 'admin').agency;
  const b = accounts.createAgency({ name: 'Boshqa', login: 'boshqa', password: 'Boshqa-123' }, 'admin').agency;

  async function login(loginName, password) {
    const res = { headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; } };
    await accounts.handle({ method: 'POST', headers: { 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' }, body: JSON.stringify({ login: loginName, password }) }, res, '/api/agency/login');
    assert.strictEqual(res.status, 200, 'login ok');
    return String(res.headers['set-cookie']).split(';')[0];
  }
  async function call(cookie, method, pathname, body) {
    const res = {};
    await panel.handle({ method, headers: { cookie: cookie || '', 'content-type': 'application/json' }, body: body === undefined ? '' : JSON.stringify(body) }, res, pathname);
    return res;
  }
  return { accounts, operators, a, b, login, call, verified };
}

test('agency panel: only a logged-in agency can use it; it sees the bot name and the operator catalog', async t => {
  const { login, call } = setup(t);
  assert.strictEqual((await call('', 'GET', '/api/agency/panel')).status, 401);
  const cookie = await login('sayyoh', 'Sayyoh-123');
  const p = await call(cookie, 'GET', '/api/agency/panel');
  assert.deepStrictEqual(p.body, { bot: 'tezbooking_bot', paymentMode: 'manual', operatorsEnabled: true });
  const ops = await call(cookie, 'GET', '/api/agency/operators');
  assert.deepStrictEqual(ops.body.catalog.map(o => o.id), ['kompas']);
  assert.deepStrictEqual(ops.body.connections, []);
});

test('agency panel: an agency connects its own operator login (checked once), never sees the password, others do not see it', async t => {
  const { login, call, verified } = setup(t);
  const cookieA = await login('sayyoh', 'Sayyoh-123');
  const r = await call(cookieA, 'POST', '/api/agency/operators/connect', { operatorId: 'kompas', login: 'sayyoh-kompas', password: SECRET });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.checked, true);
  assert.strictEqual(r.body.connection.status, 'ok');
  assert.ok(!JSON.stringify(r.body).includes(SECRET));
  assert.deepStrictEqual(verified, ['sayyoh-kompas']);

  const listA = await call(cookieA, 'GET', '/api/agency/operators');
  assert.strictEqual(listA.body.connections.length, 1);
  assert.ok(!JSON.stringify(listA.body).includes(SECRET));
  const cookieB = await login('boshqa', 'Boshqa-123');
  assert.deepStrictEqual((await call(cookieB, 'GET', '/api/agency/operators')).body.connections, [], 'other agency sees nothing');
  assert.strictEqual((await call(cookieB, 'POST', '/api/agency/operators/disconnect', { operatorId: 'kompas' })).status, 404, 'cannot remove another agency\'s login');

  assert.strictEqual((await call(cookieA, 'POST', '/api/agency/operators/disconnect', { operatorId: 'kompas' })).status, 200);
  assert.deepStrictEqual((await call(cookieA, 'GET', '/api/agency/operators')).body.connections, []);
});

test('agency panel: login checks on the operator site are rate limited per agency', async t => {
  const { login, call, verified } = setup(t);
  const cookie = await login('sayyoh', 'Sayyoh-123');
  await call(cookie, 'POST', '/api/agency/operators/connect', { operatorId: 'kompas', login: 'x', password: 'wrong' });
  let last;
  for (let i = 0; i < CHECKS_PER_WINDOW + 2; i++) last = await call(cookie, 'POST', '/api/agency/operators/check', { operatorId: 'kompas' });
  assert.strictEqual(last.status, 429);
  assert.strictEqual(last.body.error, 'too_many_checks');
  assert.strictEqual(verified.length, CHECKS_PER_WINDOW, 'no login attempts beyond the limit');
});

test('owner panel problems: pending payment, failed operator login, expiring and expired tariffs come first', () => {
  const now = Date.parse('2026-12-02T10:00:00Z');
  const D = 86400000;
  const base = { status: 'active', pending: 0, lastLogin: now - D, operators: { n: 2, failed: 0 } };
  const list = [
    Object.assign({}, base, { id: '1', name: 'Yaxshi', login: 'ok', active: true, paidUntil: now + 60 * D }),
    Object.assign({}, base, { id: '2', name: 'Tugayapti', login: 'exp', active: true, paidUntil: now + 3 * D }),
    Object.assign({}, base, { id: '3', name: 'Tugagan', login: 'old', active: false, paidUntil: now - 2 * D }),
    Object.assign({}, base, { id: '4', name: 'Kutyapti', login: 'pay', active: false, paidUntil: null, pending: 1 }),
    Object.assign({}, base, { id: '5', name: 'Login xato', login: 'bad', active: true, paidUntil: now + 90 * D, operators: { n: 1, failed: 1 } }),
    Object.assign({}, base, { id: '6', name: 'Bloklangan', login: 'blk', status: 'blocked', active: false, paidUntil: now + 9 * D })
  ];
  const p = agencyProblems(list, now);
  const kinds = p.map(x => x.login + ':' + x.kind);
  assert.ok(!kinds.some(k => k.startsWith('ok:')), 'healthy agency has no problems');
  assert.ok(kinds.includes('exp:expiring') && kinds.includes('old:expired') && kinds.includes('pay:pending_payment') && kinds.includes('bad:operator_login_failed') && kinds.includes('blk:blocked'));
  assert.ok(!kinds.includes('pay:no_tariff'), 'waiting for payment is not also "no tariff"');
  const firstInfo = p.findIndex(x => x.severity === 'info');
  assert.ok(p.slice(0, firstInfo).every(x => x.severity !== 'info'), 'important problems first');
  assert.match(p.find(x => x.kind === 'expiring').text, /3 kunda/);
});
