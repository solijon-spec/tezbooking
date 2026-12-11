'use strict';

// Operator × yo'nalish matritsasi: faqat haqiqiy qidiruvlardan; "yo'nalish yo'q" xato emas, xato "paket yo'q" emas;
// bazadan berilgani yozilmaydi; faylda saqlanadi; navbat muammosi operator xatosidan alohida.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCoverage, statusOf } = require('../server/live/coverage');
const { createLive } = require('../server/live');

test('holat kodlari: javob berdi / yo\'nalish yo\'q / moslama yo\'q / texnik xatolar alohida', () => {
  const s = (r) => statusOf(Object.assign({ id: 'a' }, r));
  assert.equal(s({ status: 'ok', count: 3 }), 'SUCCESS');
  assert.equal(s({ status: 'ok', count: 0 }), 'NO_RESULTS');
  assert.equal(s({ status: 'empty' }), 'NO_RESULTS');
  assert.equal(s({ status: 'no_country' }), 'UNSUPPORTED');
  assert.equal(s({ status: 'no_departure' }), 'DEPARTURE_UNSUPPORTED');
  assert.equal(s({ status: 'no_mapping' }), 'MAPPING_MISSING');
  assert.equal(s({ status: 'error', error: 'queue_timeout' }), 'QUEUE_TIMEOUT');
  assert.equal(s({ status: 'error', error: 'timeout' }), 'OPERATOR_TIMEOUT');
  assert.equal(s({ status: 'error', error: 'verification_required' }), 'CAPTCHA_REQUIRED');
  assert.equal(s({ status: 'error', error: 'authorization_required' }), 'AUTH_REQUIRED');
  assert.equal(s({ status: 'busy', error: 'throttled' }), 'RATE_LIMITED');
  assert.equal(s({ status: 'error', error: 'source_blocked' }), 'SOURCE_BLOCKED');
  assert.equal(s({ status: 'error', error: 'upstream_unavailable' }), 'OPERATOR_ERROR');
});

test('ulush va vaqt: yo\'nalish yo\'q — javob; xato — javob emas; so\'ralmagan — hisobga kirmaydi; bazadan — yozilmaydi', () => {
  let t = 1000;
  const cov = createCoverage({ now: () => t });
  cov.record('tr', { id: 'a', status: 'ok', count: 120, opMs: 4000, sent: true });
  cov.record('tr', { id: 'a', status: 'error', error: 'timeout', count: 0, opMs: 40000, sent: true, detail: { phase: 'meta', code: 'ABORT_ERR' } });
  cov.record('tr', { id: 'a', status: 'error', error: 'verification_required', paused: 'captcha', count: 0, sent: false });
  cov.record('tr', { id: 'a', status: 'ok', count: 999, dbAt: 5, sent: false });           // bazadan — yangi tekshiruv emas
  cov.record('lk', { id: 'a', status: 'no_country', count: 0, opMs: 3000, sent: true });
  const m = cov.matrix([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  assert.deepEqual(m.countries.slice(0, 7), ['tr', 'ae', 'lk', 'mv', 'eg', 'th', 'vn']);
  const tr = m.rows[0].cells.tr;
  assert.equal(tr.code, 'CAPTCHA_REQUIRED', 'oxirgi holat (pauza ham ko\'rinadi)');
  assert.equal(tr.last.sent, false);
  assert.equal(tr.runs, 2, 'so\'ralmagan va bazadan berilgani hisobga kirmadi');
  assert.equal(tr.successRate, 50);
  assert.equal(tr.lastOk.count, 120);
  assert.equal(tr.lastFail.code, 'OPERATOR_TIMEOUT');
  assert.match(tr.lastFail.reason, /phase=meta/);
  assert.equal(tr.medianMs, 4000, 'vaqt — faqat javob berganlar bo\'yicha');
  assert.equal(m.rows[0].cells.lk.code, 'UNSUPPORTED');
  assert.equal(m.rows[0].cells.lk.successRate, 100, '"yo\'nalish yo\'q" texnik xato emas');
  assert.equal(m.rows[1].cells.tr.code, 'NOT_TESTED');
  assert.doesNotMatch(JSON.stringify(m), /password|cookie|token|login/i);
});

test('faylda saqlanadi va qayta yuklanadi', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-'));
  const file = path.join(dir, 'operator-coverage.json');
  try {
    const a = createCoverage({ file });
    a.record('ae', { id: 'kazunion', status: 'ok', count: 599, opMs: 18200, sent: true });
    a.stop();
    const b = createCoverage({ file });
    const c = b.matrix([{ id: 'kazunion', name: 'Kazunion' }]).rows[0].cells.ae;
    assert.deepEqual([c.code, c.lastOk.count, c.medianMs], ['SUCCESS', 599, 18200]);
    b.stop();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('admin: /live-coverage faqat admin sessiyasi bilan; sinov natijasi matritsaga tushadi', async () => {
  const { EventEmitter } = require('node:events');
  const { createAdminApi } = require('../server/admin');
  const { createLiveTester } = require('../server/live/tester');
  const live = createLive({
    sendJson: () => {}, refreshMs: 0, env: {}, coverage: createCoverage(), config: { tourTickets: false },
    operators: [{ id: 'a', name: 'A', search: 'https://a.example/search_tour' }],
    searches: { tours: async (op, q) => ({ offers: [{ opId: 'a', hotel: 'H', checkIn: q.date, nights: 7, price: 1335.5, avail: 'ok' }] }), hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] }) }
  });
  const tester = createLiveTester({ live });
  const api = createAdminApi({
    db: null, password: 'Test-Admin-Pass-2026', notify: () => {}, accounts: {}, live, liveTester: tester,
    readBody: async (req) => JSON.stringify(req.body),
    sendJson: (res, status, body) => { res.statusCode = status; res.body = body; res.emit('finish'); }
  });
  const call = async (method, route, { body, cookie } = {}) => {
    const req = { method, body, headers: { 'content-type': 'application/json', cookie: cookie || '' }, socket: { remoteAddress: '203.0.113.9' } };
    const res = Object.assign(new EventEmitter(), { statusCode: 0, body: null, headers: {}, setHeader(k, v) { this.headers[k] = v; } });
    await api.handle(req, res, '/api/admin' + route, new URL('http://x/api/admin' + route));
    return res;
  };
  try {
    assert.equal((await call('GET', '/live-coverage')).statusCode, 401);
    const login = await call('POST', '/login', { body: { password: 'Test-Admin-Pass-2026' } });
    const cookie = String(login.headers['Set-Cookie']).split(';')[0];
    const date = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    assert.equal((await call('POST', '/live-test', { body: { items: [{ op: 'a', country: 'mv', date, nights: '7', adults: '2' }] }, cookie })).statusCode, 202);
    await tester.wait();
    const m = (await call('GET', '/live-coverage', { cookie })).body;
    const cell = m.rows[0].cells.mv;
    assert.deepEqual([cell.code, cell.last.count], ['SUCCESS', 1]);
  } finally { live.stop(); }
});

test('SAMO: davlat moslamasi yo\'q — "no_mapping" (operator "sotmaydi" deyilmaydi)', async () => {
  const sh = require('../server/live/safe-http');
  const orig = sh.createSafeFetch;
  const SEARCH = 'https://op.example/search_tour';
  const html = (s) => { const r = new Response(s, { status: 200 }); Object.defineProperty(r, 'url', { value: SEARCH }); return r; };
  sh.createSafeFetch = () => async (url) => {
    const u = new URL(url, SEARCH);
    if (!u.searchParams.get('samo_action')) return html('<select name="TOWNFROMINC"><option value="1">Ташкент</option></select>');
    return html(`controls.STATEINC).addOptions( [{inc: '8', title: 'Турция'}] )`);
  };
  delete require.cache[require.resolve('../server/live/samo')];
  let samo;
  try { samo = require('../server/live/samo'); } finally { sh.createSafeFetch = orig; }
  const q = { from: 'tas', nights: 7, adults: 2, childAges: [], window: 0, date: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10) };
  assert.equal((await samo.search({ id: 'map-test', search: SEARCH }, Object.assign({ country: 'zz' }, q))).note, 'no_mapping');
  assert.equal((await samo.search({ id: 'map-test', search: SEARCH }, Object.assign({ country: 'mv' }, q))).note, 'no_country', 'moslama bor, operator ro\'yxatida yo\'q');
  delete require.cache[require.resolve('../server/live/samo')];
});

test('createLive: umumiy qidiruv va navbat — matritsada; navbatda qolgan operator "javob bermadi" emas', async () => {
  const cov = createCoverage();
  let release;
  const gate = new Promise(r => { release = r; });
  const live = createLive({
    sendJson: () => {}, refreshMs: 0, siteWaitMs: 150, env: {}, coverage: cov,
    config: { globalConcurrency: 1, operatorConcurrency: 1, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false },
    operators: [{ id: 'slow', name: 'slow', search: 'https://s.example/search_tour' }, { id: 'quick', name: 'quick', search: 'https://q.example/search_tour' }],
    searches: {
      tours: async (op, q) => { if (op.id === 'slow') await gate; return { offers: [{ opId: op.id, hotel: 'H', checkIn: q.date, nights: 7, price: 1415.38, avail: 'ok' }] }; },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    }
  });
  try {
    await live.search('tours', { country: 'tr', date: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10), nights: '7', adults: '2', from: 'tas', window: '0' });
    const m1 = live.coverageMatrix();
    const quick1 = m1.rows.find(r => r.id === 'quick').cells.tr;
    assert.equal(quick1.code, 'QUEUE_TIMEOUT', 'navbatda qolgan — operator aybi emas');
    assert.equal(quick1.runs, 0, 'so\'ralmagan — ulushga kirmaydi');
    release();
    await new Promise(r => setTimeout(r, 50));
    const m2 = live.coverageMatrix();
    assert.equal(m2.rows.find(r => r.id === 'slow').cells.tr.code, 'SUCCESS', 'sekin operator javobi keyin yozildi');
    assert.equal(m2.rows.find(r => r.id === 'quick').cells.tr.code, 'SUCCESS', 'navbatdan chiqqach haqiqiy javob yozildi');
  } finally { live.stop(); }
});
