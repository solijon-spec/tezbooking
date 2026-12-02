'use strict';

// Tur firma "Chiqish" bosmaguncha kirgan holda qoladi: sessiya bazada (deploy/qayta ishga tushishdan keyin ham),
// owner o'zi yozgan parolni beradi va bu firmani saytdan chiqarmaydi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAccounts } = require('../server/accounts');

function harness(db) {
  const accounts = createAccounts({ db, sendJson: (res, status, body) => { res.status = status; res.body = body; }, readBody: async (req) => req.body || '' });
  const call = async (pathname, { method = 'GET', body, cookie } = {}) => {
    const headers = { 'content-type': 'application/json' };
    if (cookie) headers.cookie = cookie;
    const res = { headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; } };
    await accounts.handle({ method, headers, body: body ? JSON.stringify(body) : '', socket: { remoteAddress: '10.0.0.5' } }, res, pathname);
    return res;
  };
  return { accounts, call };
}

test('agency stays logged in after a server restart until it logs out; owner-set password keeps it logged in', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-sess-'));
  const file = path.join(dir, 'test.db');
  const db = require('../server/db').open(file);
  t.after(() => { try { db.raw.close(); } catch (e) { /* yopilgan */ } fs.rmSync(dir, { recursive: true, force: true }); });

  const one = harness(db);
  const created = one.accounts.createAgency({ name: 'Sayyoh Travel', login: 'sayyoh', password: 'Sayyoh2026' }, 'admin');
  const login = await one.call('/api/agency/login', { method: 'POST', body: { login: 'sayyoh', password: 'Sayyoh2026' } });
  assert.strictEqual(login.status, 200);
  const setCookie = login.headers['set-cookie'];
  assert.match(setCookie, /Max-Age=31536000/, 'cookie lives a year, not a session');
  const cookie = setCookie.split(';')[0];

  // "Deploy": yangi jarayon — xotira bo'sh, sessiya bazadan topiladi
  const two = harness(db);
  const me = await two.call('/api/agency/me', { cookie });
  assert.strictEqual(me.status, 200, 'still logged in after restart');
  assert.strictEqual(me.body.agency.login, 'sayyoh');
  assert.match(me.headers['set-cookie'] || '', /Max-Age=31536000/, 'each visit extends the cookie');

  // Owner o'zi yozgan parolni beradi — firma chiqarilmaydi
  assert.strictEqual(two.accounts.resetPassword(created.agency.id, { password: 'Yangi2026parol' }), 'Yangi2026parol');
  assert.strictEqual((await two.call('/api/agency/me', { cookie })).status, 200, 'owner password change does not sign the agency out');
  assert.deepStrictEqual(two.accounts.resetPassword(created.agency.id, { password: 'qisqa' }), { error: 'weak_password' });
  assert.strictEqual((await two.call('/api/agency/login', { method: 'POST', body: { login: 'sayyoh', password: 'Yangi2026parol' } })).status, 200);

  // "Chiqish" — boshqa jarayonda ham kirib bo'lmaydi
  await two.call('/api/agency/logout', { method: 'POST', cookie });
  assert.strictEqual((await harness(db).call('/api/agency/me', { cookie })).status, 401);

  // Owner "hamma qurilmalardan chiqarish"ni belgilasa — sessiyalar yopiladi
  const again = (await two.call('/api/agency/login', { method: 'POST', body: { login: 'sayyoh', password: 'Yangi2026parol' } })).headers['set-cookie'].split(';')[0];
  assert.strictEqual((await two.call('/api/agency/me', { cookie: again })).status, 200);
  two.accounts.resetPassword(created.agency.id, { password: 'Boshqa2026parol', signOut: true });
  assert.strictEqual((await harness(db).call('/api/agency/me', { cookie: again })).status, 401);
  // Token bazada ochiq saqlanmaydi
  const rows = db.raw.prepare('SELECT token_hash FROM agency_sessions').all();
  assert.ok(rows.every(r => !again.includes(r.token_hash)));
});
