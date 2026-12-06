'use strict';

// Tur firmalarning o'z operator kabinetlari: shifrlash, ulash, tekshirish va qidiruvda firma natijasining alohidaligi.
// Operator saytlariga so'rov yuborilmaydi — tekshirish va qidiruv soxta funksiyalar bilan.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createSecretBox } = require('../server/secret-box');
const { createOperatorLinks, cleanUrl } = require('../server/operators');
const { createAccounts } = require('../server/accounts');
const { createLive } = require('../server/live');

const SECRET = 'Maxfiy-Parol-42!';
const futureDate = () => new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);

function setup(t, { verify } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tezbooking-ops-'));
  const db = require('../server/db').open(path.join(dir, 'test.db'));
  t.after(() => { try { db.raw.close(); } catch (e) { /* yopilgan */ } fs.rmSync(dir, { recursive: true, force: true }); });
  const accounts = createAccounts({ db, sendJson: () => {}, readBody: async () => '' });
  const a = accounts.createAgency({ name: 'Sayyoh Travel', login: 'sayyoh' }, 'admin').agency;
  const b = accounts.createAgency({ name: 'Boshqa Firma', login: 'boshqa' }, 'admin').agency;
  const forgotten = [];
  const live = {
    OPERATORS: [
      { id: 'kompas', name: 'Kompas Tour', search: 'https://a.example/search_tour' },
      { id: 'pegas', name: 'Pegas Touristik', search: 'https://p.example/PackageSearch', adapter: 'pegas', loginOnly: true }
    ],
    forgetAgency: (agencyId, opId) => forgotten.push(agencyId + '/' + (opId || '*'))
  };
  const box = createSecretBox({ key: crypto.randomBytes(32) });
  const verifyCalls = [];
  const links = createOperatorLinks({
    db, box, live, accounts,
    verify: verify || (async (op, creds) => { verifyCalls.push({ op, creds }); return { ok: true }; })
  });
  return { db, accounts, a, b, links, box, forgotten, verifyCalls };
}

test('secret box: seals with a random IV, opens only with the same key, never stores plain text', () => {
  const box = createSecretBox({ key: crypto.randomBytes(32) });
  const s1 = box.seal(SECRET), s2 = box.seal(SECRET);
  assert.notStrictEqual(s1, s2, 'random IV');
  assert.ok(!s1.includes(SECRET));
  assert.strictEqual(box.open(s1), SECRET);
  const other = createSecretBox({ key: crypto.randomBytes(32) });
  assert.strictEqual(other.open(s1), null, 'another key cannot open it');
  assert.strictEqual(box.open(s1.slice(0, -4) + 'AAAA'), null, 'tampered value is rejected');
  assert.strictEqual(box.open('garbage'), null);
});

test('secret box: key file is created once and reused', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tezbooking-key-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const keyFile = path.join(dir, 'operator-secret.key');
  const sealed = createSecretBox({ keyFile, env: {} }).seal('x');
  assert.ok(fs.existsSync(keyFile));
  assert.strictEqual(createSecretBox({ keyFile, env: {} }).open(sealed), 'x', 'same key after restart');
  assert.throws(() => createSecretBox({ env: { OPERATOR_SECRET_KEY: 'too-short' } }), /32 bytes/);
});

test('operator URLs: only public HTTPS hosts are accepted', () => {
  assert.ok(cleanUrl('https://online.newop.uz/search_tour'));
  for (const bad of ['http://online.newop.uz/', 'https://localhost/', 'https://127.0.0.1/', 'https://user:pw@op.uz/', 'https://op.uz:8443/', 'javascript:alert(1)', 'ftp://op.uz/']) {
    assert.strictEqual(cleanUrl(bad), null, bad);
  }
});

test('admin adds a SAMO operator by its cabinet link; it joins search, an "other" site does not', t => {
  const { links } = setup(t);
  const r = links.addOperator({ name: "Sun Way Tour", platform: 'samo', url: 'https://online.sunway.uz/cl_refer?x=1' });
  assert.ok(r.operator, JSON.stringify(r));
  assert.match(r.operator.id, /^c-sun-way-tour$/);
  assert.strictEqual(r.operator.searchUrl, 'https://online.sunway.uz/search_tour');
  assert.strictEqual(r.operator.loginOnly, true, 'by default only with an agency login');
  assert.strictEqual(r.operator.searchable, true);

  const other = links.addOperator({ name: 'Own System Tours', platform: 'other', url: 'https://b2b.ownsys.uz/login' });
  assert.strictEqual(other.operator.searchable, false);
  assert.deepStrictEqual(links.extraOperators().map(o => o.id), ['c-sun-way-tour']);

  assert.strictEqual(links.addOperator({ name: 'Dup', platform: 'samo', url: 'https://online.sunway.uz/' }).error, 'duplicate_site');
  assert.strictEqual(links.addOperator({ name: 'X', platform: 'samo', url: 'https://x.uz/' }).error, 'bad_name');
  assert.strictEqual(links.addOperator({ name: 'Bad', platform: 'samo', url: 'http://x.uz/' }).error, 'bad_url');
  assert.strictEqual(links.addOperator({ name: 'Bad', platform: 'amadeus', url: 'https://x.uz/' }).error, 'bad_platform');

  assert.ok(links.updateOperator('c-sun-way-tour', { enabled: false }));
  assert.deepStrictEqual(links.extraOperators(), [], 'disabled operator leaves search');
  assert.strictEqual(links.updateOperator('kompas', { enabled: false }), null, 'built-in operators are not editable');
});

test('connecting an operator to an agency stores the password encrypted and never returns it', t => {
  const { links, a, b, db, forgotten } = setup(t);
  const r = links.connect(a.id, 'kompas', 'sayyoh-agent', SECRET);
  assert.ok(r.connection);
  assert.strictEqual(r.connection.status, 'pending');
  assert.ok(forgotten.includes(a.id + '/kompas'), 'old sessions/cache of this agency are dropped');

  const row = db.raw.prepare('SELECT * FROM agency_operators').get();
  assert.ok(!row.secret.includes(SECRET), 'database holds only ciphertext');
  assert.ok(!JSON.stringify(links.connections(a.id)).includes(SECRET), 'API view has no password');
  assert.deepStrictEqual(links.connections(b.id), [], 'other agency sees nothing');

  const ctx = links.agencyContext(a.id);
  const ops = ctx.ops();
  assert.strictEqual(ops.length, 1);
  assert.deepStrictEqual(Object.assign({}, ops[0].creds), { login: 'sayyoh-agent', password: SECRET });
  assert.strictEqual(ops[0].authKey, 'a:' + a.id + ':kompas');
  assert.strictEqual(ops[0].loginOnly, true);
  assert.strictEqual(links.agencyContext(b.id), null);

  // Bo'sh parol bilan qayta saqlash — faqat login almashadi
  const sigBefore = ctx.sig;
  links.connect(a.id, 'kompas', 'new-login', '');
  const again = links.agencyContext(a.id);
  assert.strictEqual(again.ops()[0].creds.password, SECRET);
  assert.strictEqual(again.ops()[0].creds.login, 'new-login');
  assert.notStrictEqual(again.sig, sigBefore, 'cache key changes when the login changes');

  assert.strictEqual(links.connect(b.id, 'kompas', 'x', '').error, 'bad_password', 'new connection needs a password');
  assert.strictEqual(links.connect(a.id, 'nope', 'x', 'y').error, 'bad_operator');
  assert.strictEqual(links.connect('nope', 'kompas', 'x', 'y').error, 'not_found');

  assert.ok(links.disconnect(a.id, 'kompas'));
  assert.strictEqual(links.agencyContext(a.id), null);
});

test('checking a login: wrong password marks it failed and keeps it out of searches until fixed', async t => {
  let answer = { ok: false, error: 'auth_failed' };
  const calls = [];
  const { links, a } = setup(t, { verify: async (op, creds) => { calls.push(creds.login); return answer; } });
  links.connect(a.id, 'pegas', 'agent@sayyoh.uz', SECRET);
  const bad = await links.check(a.id, 'pegas');
  assert.strictEqual(bad.status, 'failed');
  assert.strictEqual(bad.error, 'auth_failed');
  assert.deepStrictEqual(links.agencyContext(a.id).ops(), [], 'rejected login is not used (operator account must not get locked)');

  answer = { ok: true };
  links.connect(a.id, 'pegas', 'agent@sayyoh.uz', 'Yangi-Parol-1');
  const ok = await links.check(a.id, 'pegas');
  assert.strictEqual(ok.status, 'ok');
  assert.strictEqual(links.agencyContext(a.id).ops().length, 1);
  assert.deepStrictEqual(calls, ['agent@sayyoh.uz', 'agent@sayyoh.uz']);

  // "Boshqa tizim" operatori: tekshirib bo'lmaydi — holat "manual", qidiruvga kirmaydi
  const other = links.addOperator({ name: 'Own System Tours', platform: 'other', url: 'https://b2b.ownsys.uz/login' }).operator;
  links.connect(a.id, other.id, 'me', 'pw');
  assert.strictEqual((await links.check(a.id, other.id)).status, 'manual');
  assert.strictEqual(calls.length, 2, 'no login attempt for unsupported sites');
  assert.strictEqual(links.agencyContext(a.id).ops().length, 1);
});

test('removing an admin-added operator also removes agency logins for it', t => {
  const { links, a } = setup(t);
  const op = links.addOperator({ name: 'Sun Way Tour', platform: 'samo', url: 'https://online.sunway.uz/' }).operator;
  links.connect(a.id, op.id, 'l', 'p');
  assert.strictEqual(links.countsByAgency()[a.id].n, 1);
  assert.ok(links.removeOperator(op.id));
  assert.deepStrictEqual(links.connections(a.id), []);
  assert.strictEqual(links.removeOperator('kompas'), null, 'built-in cannot be removed');
});

test('operator cabinet sessions are kept per agency; one agency\'s wrong password does not block another', async () => {
  const { createAuth, authError } = require('../server/live/auth');
  const logins = [];
  const auth = createAuth({
    logon: async (op, creds) => {
      logins.push(creds.login);
      if (creds.password !== 'good') throw authError('LIVE_AUTH_FAILED');
      return 'cookie-' + creds.login;
    }
  });
  const op = (agency, password) => ({ id: 'kompas', search: 'https://a.example/search_tour', creds: { login: agency, password }, authKey: 'a:' + agency + ':kompas' });
  assert.strictEqual(await auth.session(op('A', 'good')), 'cookie-A');
  assert.strictEqual(await auth.session(op('B', 'bad')), '');
  assert.strictEqual(await auth.session(op('A', 'good')), 'cookie-A', 'A reuses its own session');
  assert.strictEqual(await auth.session(op('B', 'bad')), '', 'B is not retried right away');
  assert.deepStrictEqual(logins, ['A', 'B']);
  assert.strictEqual(auth.status('a:A:kompas').status, 'authenticated');
  assert.strictEqual(auth.status('a:B:kompas').status, 'failed');
  auth.reset('a:B:');
  assert.strictEqual(auth.status('a:B:kompas').status, 'pending', 'reset by agency prefix');
  assert.strictEqual(auth.status('a:A:kompas').status, 'authenticated', 'other agency untouched');
  // .env logini yo'q operator uchun umumiy holat o'zgarmaydi
  assert.strictEqual(auth.status('kompas', {}).status, 'none');
});

test('search: an agency with its own cabinet gets its contract prices; others still get the public result', async t => {
  const seen = [];
  let response;
  const live = createLive({
    sendJson: (_res, status, body) => { response = { status, body }; },
    operators: [
      { id: 'kompas', name: 'Kompas Tour', search: 'https://a.example/search_tour' },
      { id: 'pegas', name: 'Pegas', search: 'https://p.example/PackageSearch', adapter: 'pegas', loginOnly: true }
    ],
    extraOperators: () => [{ id: 'c-sunway', name: 'Sun Way', search: 'https://s.example/search_tour', adapter: 'samo', loginOnly: true }],
    searches: {
      tours: async (op) => {
        seen.push(op.id + (op.creds ? ':' + op.creds.login : ''));
        return { offers: [{ opId: op.id, hotel: 'H ' + op.id, checkIn: futureDate(), nights: 7, price: op.creds ? 900 : 1000, avail: 'ok' }] };
      },
      hotels: async () => ({ offers: [] }),
      flights: async () => ({ offers: [] })
    },
    config: { globalConcurrency: 4, operatorConcurrency: 2, maxQueue: 20, perClientRate: 100, globalRate: 100, tourTickets: false },
    refreshMs: 0,
    env: {}
  });
  t.after(() => live.stop());

  const agencyCtx = (id, login) => ({
    agency: {
      id, sig: 's1',
      ops: () => [
        { id: 'kompas', name: 'Kompas Tour', search: 'https://a.example/search_tour', loginOnly: true, creds: { login, password: 'p' }, authKey: 'a:' + id + ':kompas' },
        { id: 'c-sunway', name: 'Sun Way', search: 'https://s.example/search_tour', adapter: 'samo', loginOnly: true, creds: { login, password: 'p' }, authKey: 'a:' + id + ':c-sunway' }
      ]
    }
  });
  const req = { method: 'GET', headers: {}, socket: { remoteAddress: '10.0.0.9' } };
  const url = () => new URL('http://local/api/live/tours?country=tr&date=' + futureDate() + '&nights=7&adults=2&window=0');
  const byOp = (body) => Object.fromEntries(body.offers.map(o => [o.opId, o.price]));

  // Ochiq (umumiy): faqat loginsiz ishlaydigan operator; loginOnly operatorlar (pegas, sun way) yo'q
  await live.handle(req, {}, '/api/live/tours', url(), { agency: null });
  assert.deepStrictEqual(byOp(response.body), { kompas: 1000 });

  // Firma A: kompas — o'z kabineti narxi (umumiy natija o'rniga), sun way — faqat unga
  await live.handle(req, {}, '/api/live/tours', url(), agencyCtx('A', 'agent-a'));
  assert.deepStrictEqual(byOp(response.body), { kompas: 900, 'c-sunway': 900 });
  assert.ok(response.body.operators.find(s => s.id === 'kompas').own);
  assert.ok(seen.includes('kompas:agent-a') && seen.includes('c-sunway:agent-a'));

  // Firma B (o'z kabineti yo'q) va mehmon: A ning natijasi ularga chiqmaydi
  await live.handle(req, {}, '/api/live/tours', url(), { agency: null });
  assert.deepStrictEqual(byOp(response.body), { kompas: 1000 });
  assert.strictEqual(seen.filter(s => s === 'kompas').length, 1, 'public result came from the shared cache');

  // Firma C — o'z logini bilan, A ning keshidan emas
  await live.handle(req, {}, '/api/live/tours', url(), agencyCtx('C', 'agent-c'));
  assert.ok(seen.includes('kompas:agent-c'), 'each agency searches with its own login');

  // Status: sayt admin qo'shgan operatorni nomi bilan taniy oladi
  await live.handle(req, {}, '/api/live/status', new URL('http://local/api/live/status'), agencyCtx('A', 'agent-a'));
  const sun = response.body.catalog.find(c => c.id === 'c-sunway');
  assert.deepStrictEqual({ name: sun.name, own: sun.own, site: sun.site }, { name: 'Sun Way', own: true, site: 'https://s.example/' });
});

test('a hanging operator login is cut off and the search continues without it; it is not retried on every search', async (tc) => {
  // Kirish vaqt chegarasi taymeri unref qilingan — testda hodisalar sikli ochiq tursin
  const keep = setInterval(() => {}, 1000); tc.after(() => clearInterval(keep));
  const { createAuth } = require('../server/live/auth');
  let t = 1000, calls = 0;
  const auth = createAuth({
    logonTimeoutMs: 50, unavailableRetryMs: 5 * 60000,
    // Sahifa tugamaydi (Centrum kabi): faqat signal bilan to'xtaydi
    logon: (op, creds, signal) => { calls++; return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))); }
  });
  const op = { id: 'centrum', search: 'https://c.example/search_tour', creds: { login: 'l', password: 'p' }, authKey: 'a:x:centrum' };
  const started = Date.now();
  assert.strictEqual(await auth.session(op, null, { now: () => t }), '', 'no cookie — search goes on via the public page');
  assert.ok(Date.now() - started < 2000, 'did not wait for the whole search timeout');
  assert.strictEqual(auth.status('a:x:centrum').error, 'auth_unavailable');
  t += 60000;
  assert.strictEqual(await auth.session(op, null, { now: () => t }), '');
  assert.strictEqual(calls, 1, 'not retried within 5 minutes');
  t += 5 * 60000;
  await auth.session(op, null, { now: () => t });
  assert.strictEqual(calls, 2, 'retried after the pause');
});
