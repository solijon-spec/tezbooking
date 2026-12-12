'use strict';

// Owner panel: alohida admin akkauntlari va 2FA (2026-12-11 audit). Umumiy parol faqat akkaunt yo'q paytda;
// 2FA kodi bir marta ishlaydi; jurnalda kim qilgani yoziladi; parol va 2FA siri jurnalga ham, ro'yxatga ham tushmaydi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { open } = require('../server/db');
const { createAdminApi } = require('../server/admin');
const A = require('../server/admin-auth');

function harness(t, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-admins-'));
  const db = open(path.join(dir, 'tezbooking.db'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const make = (e) => createAdminApi({
    db, password: 'Shared-Owner-Pass-1', notify: () => {}, env: e, accounts: { listPayments: () => [], agencyCount: () => ({}) },
    readBody: async (req) => JSON.stringify(req.body),
    sendJson: (res, status, body) => { res.statusCode = status; res.body = body; res.emit('finish'); }
  });
  let api = make(env);
  const call = async (method, route, { body, cookie } = {}) => {
    const req = { method, body, headers: { 'content-type': 'application/json', cookie: cookie || '' }, socket: { remoteAddress: '198.51.100.7' } };
    const res = Object.assign(new EventEmitter(), { statusCode: 0, body: null, headers: {}, setHeader(k, v) { this.headers[k] = v; } });
    await api.handle(req, res, '/api/admin' + route, new URL('http://x/api/admin' + route));
    return res;
  };
  const cookieOf = (res) => String(res.headers['Set-Cookie']).split(';')[0];
  return { db, call, cookieOf, reopen: (e) => { api = make(e); } };
}

test('admin akkauntlari: umumiy parol akkaunt yaratilgach yopiladi; shaxsiy login + 2FA; kod qayta ishlamaydi; jurnalda kim', async (t) => {
  const h = harness(t);
  // 1) Akkaunt yo'q — umumiy parol ishlaydi
  const legacy = await h.call('POST', '/login', { body: { password: 'Shared-Owner-Pass-1' } });
  assert.equal(legacy.statusCode, 200);
  const c0 = h.cookieOf(legacy);
  assert.equal((await h.call('POST', '/admins/create', { body: { login: 'ali', password: 'short' }, cookie: c0 })).body.error, 'weak_admin_password');
  const made = await h.call('POST', '/admins/create', { body: { login: 'ali', password: 'Ali-uzun-parol-77', confirmPassword: 'Shared-Owner-Pass-1' }, cookie: c0 });
  assert.equal(made.statusCode, 200);
  assert.deepEqual(made.body.admins.map(u => [u.login, u.totp, u.disabled]), [['ali', false, false]]);
  assert.ok(!JSON.stringify(made.body).includes('pass_hash') && !JSON.stringify(made.body).includes('scrypt'), 'xesh panelga qaytmaydi');
  // 2) Endi umumiy parol yopiq
  const shared = await h.call('POST', '/login', { body: { password: 'Shared-Owner-Pass-1' } });
  assert.deepEqual([shared.statusCode, shared.body.error], [401, 'login_required']);
  assert.equal((await h.call('POST', '/login', { body: { login: 'ali', password: 'xato-parol-0000' } })).body.error, 'bad_password');
  const me1 = await h.call('POST', '/login', { body: { login: 'ALI', password: 'Ali-uzun-parol-77' } });
  assert.equal(me1.statusCode, 200, 'login katta-kichik harfga qaramaydi');
  const c1 = h.cookieOf(me1);
  // 3) 2FA ni yoqish: sir -> ilova kodi bilan tasdiq
  const st = await h.call('POST', '/admins/totp/start', { body: { confirmPassword: 'Ali-uzun-parol-77' }, cookie: c1 });
  assert.match(st.body.secret, /^[A-Z2-7]{32}$/);
  assert.match(st.body.uri, /^otpauth:\/\/totp\/TezBooking%3Aali\?secret=/);
  assert.equal((await h.call('POST', '/admins/totp/confirm', { body: { code: '000000' }, cookie: c1 })).body.error, 'bad_code');
  const okc = await h.call('POST', '/admins/totp/confirm', { body: { code: A.codeAt(st.body.secret, A.counterOf(Date.now())) }, cookie: c1 });
  assert.equal(okc.statusCode, 200);
  assert.equal(okc.body.admins[0].totp, true);
  // 4) Kirish: kodsiz — code_required; noto'g'ri — bad_code; to'g'ri — kiradi; o'sha kod qayta — rad (takror hujum)
  assert.equal((await h.call('POST', '/login', { body: { login: 'ali', password: 'Ali-uzun-parol-77' } })).body.error, 'code_required');
  assert.equal((await h.call('POST', '/login', { body: { login: 'ali', password: 'Ali-uzun-parol-77', code: '123456' } })).body.error, 'bad_code');
  const now = Date.now();
  const next = A.codeAt(st.body.secret, A.counterOf(now) + 1);           // keyingi 30 s oynasi (soat farqi ±1 qabul)
  const in2 = await h.call('POST', '/login', { body: { login: 'ali', password: 'Ali-uzun-parol-77', code: next } });
  assert.equal(in2.statusCode, 200);
  assert.equal((await h.call('POST', '/login', { body: { login: 'ali', password: 'Ali-uzun-parol-77', code: next } })).body.error, 'bad_code', 'kod bir marta');
  const c2 = h.cookieOf(in2);
  const me = await h.call('GET', '/me', { cookie: c2 });
  assert.deepEqual(me.body.me, { login: 'ali', personal: true, totp: true });
  // 5) Oxirgi admin o'chirilmaydi; o'zini o'chira olmaydi
  assert.equal((await h.call('POST', '/admins/disable', { body: { id: 1, disabled: true }, cookie: c2 })).body.error, 'last_admin');
  // 6) Jurnal: kim kirdi, xato kodlar, parol va sir yo'q
  const log = h.db.adminLogList(50);
  assert.ok(log.some(e => e.action === 'login' && e.ok && /by=ali/.test(e.target)));
  assert.ok(log.some(e => e.action === 'login_2fa' && !e.ok && /by=ali/.test(e.target)));
  assert.ok(log.some(e => e.action === 'POST /admins/create' && /by=owner/.test(e.target) && /login=ali/.test(e.target)));
  const raw = JSON.stringify(h.db.raw.prepare('SELECT * FROM admin_log').all());
  assert.ok(!raw.includes('Ali-uzun-parol-77') && !raw.includes('Shared-Owner-Pass-1') && !raw.includes(st.body.secret));
});

test('admin akkauntlari: o\'chirilgan admin sessiyasi tugaydi; ADMIN_LEGACY_LOGIN=1 umumiy parolni vaqtincha qaytaradi', async (t) => {
  const h = harness(t);
  const c0 = h.cookieOf(await h.call('POST', '/login', { body: { password: 'Shared-Owner-Pass-1' } }));
  await h.call('POST', '/admins/create', { body: { login: 'ali', password: 'Ali-uzun-parol-77', confirmPassword: 'Shared-Owner-Pass-1' }, cookie: c0 });
  await h.call('POST', '/admins/create', { body: { login: 'vali', password: 'Vali-uzun-parol-88', confirmPassword: 'Shared-Owner-Pass-1' }, cookie: c0 });
  const cv = h.cookieOf(await h.call('POST', '/login', { body: { login: 'vali', password: 'Vali-uzun-parol-88' } }));
  const ca = h.cookieOf(await h.call('POST', '/login', { body: { login: 'ali', password: 'Ali-uzun-parol-77' } }));
  assert.equal((await h.call('GET', '/stats', { cookie: cv })).statusCode !== 401, true);
  assert.equal((await h.call('POST', '/admins/disable', { body: { id: 2, disabled: true, confirmPassword: 'Ali-uzun-parol-77' }, cookie: ca })).statusCode, 200);
  assert.equal((await h.call('GET', '/admins', { cookie: cv })).statusCode, 401, 'o\'chirilgan admin darhol chiqariladi');
  assert.equal((await h.call('POST', '/login', { body: { login: 'vali', password: 'Vali-uzun-parol-88' } })).statusCode, 401);
  h.reopen({ ADMIN_LEGACY_LOGIN: '1' });
  assert.equal((await h.call('POST', '/login', { body: { password: 'Shared-Owner-Pass-1' } })).statusCode, 200);
});

test('admin akkauntlari: ochiq sessiyaning o\'zi yetmaydi — parol (va 2FA kodi) qayta so\'raladi; 5 xatodan keyin sessiya yopiladi', async (t) => {
  const h = harness(t);
  const c0 = h.cookieOf(await h.call('POST', '/login', { body: { password: 'Shared-Owner-Pass-1' } }));
  const mk = (login, password, extra) => h.call('POST', '/admins/create', { body: Object.assign({ login, password }, extra), cookie: c0 });
  assert.equal((await mk('ali', 'Ali-uzun-parol-77')).body.error, 'confirm_required');
  assert.equal((await mk('ali', 'Ali-uzun-parol-77', { confirmPassword: 'boshqa-parol-000' })).body.error, 'bad_confirm');
  assert.equal((await mk('ali', 'Ali-uzun-parol-77', { confirmPassword: 'Shared-Owner-Pass-1' })).statusCode, 200);
  assert.equal((await mk('vali', 'Vali-uzun-parol-88', { confirmPassword: 'Shared-Owner-Pass-1' })).statusCode, 200);

  const login = async (extra) => h.cookieOf(await h.call('POST', '/login', { body: Object.assign({ login: 'ali', password: 'Ali-uzun-parol-77' }, extra) }));
  const other = await login();
  const mine = await login();
  const post = (route, body, cookie = mine) => h.call('POST', route, { body, cookie });
  const NEW = 'Ali-yangi-parol-99';
  // Eski parolsiz yoki noto'g'ri parol bilan almashtirilmaydi
  const no = await post('/admins/password', { id: 1, password: NEW });
  assert.deepEqual([no.statusCode, no.body.error], [403, 'confirm_required']);
  assert.equal((await post('/admins/password', { id: 1, password: NEW, confirmPassword: 'xato-parol-0000' })).body.error, 'bad_confirm');
  assert.equal((await post('/admins/password', { id: 1, password: NEW, confirmPassword: 'Ali-uzun-parol-77' })).statusCode, 200);
  assert.equal((await h.call('GET', '/admins', { cookie: mine })).statusCode, 200, 'o\'z sessiyasi qoladi');
  assert.equal((await h.call('GET', '/admins', { cookie: other })).statusCode, 401, 'boshqa sessiyalar tugaydi');

  // 2FA yoqilgach: parolning o'zi yetmaydi, kod ham kerak; kod bir marta ishlaydi
  const st = await post('/admins/totp/start', { confirmPassword: NEW });
  const step = A.counterOf(Date.now());
  assert.equal((await post('/admins/totp/confirm', { code: A.codeAt(st.body.secret, step - 1) })).statusCode, 200);
  const pw = { confirmPassword: NEW };
  assert.equal((await post('/admins/totp/start', pw)).body.error, 'confirm_required', '2FA ni kodsiz qayta sozlab bo\'lmaydi');
  assert.equal((await post('/admins/totp/reset', Object.assign({ id: 1 }, pw))).body.error, 'confirm_required');
  assert.equal((await post('/admins/totp/reset', Object.assign({ id: 1, confirmCode: '000000' }, pw))).body.error, 'bad_confirm_code');
  const code = A.codeAt(st.body.secret, step);
  assert.equal((await post('/admins/totp/reset', Object.assign({ id: 2, confirmCode: code }, pw))).statusCode, 200);
  assert.equal((await post('/admins/disable', Object.assign({ id: 2, disabled: true, confirmCode: code }, pw))).body.error, 'bad_confirm_code');

  // Parol topishga urinish: ketma-ket 5 xato — sessiya yopiladi
  for (let i = 0; i < 5; i++) await post('/admins/password', { id: 1, password: NEW, confirmPassword: 'xato-parol-0000' });
  assert.equal((await h.call('GET', '/admins', { cookie: mine })).statusCode, 401);
  const rawLog = JSON.stringify(h.db.raw.prepare('SELECT * FROM admin_log').all());
  assert.ok(!rawLog.includes(NEW) && !rawLog.includes('xato-parol-0000') && !rawLog.includes(code));
});
