'use strict';

// Operatorlarni sinash (server/live/tester.js, live.testOne): yakka test faqat bitta operatorni chaqiradi, navbat bilan sinash
// ikki operatorni bir vaqtda ishga tushirmaydi, navbatdagi kechikish operatorning sekin javobidan ajraladi,
// CAPTCHA'da qayta urinish yo'q, narx va valyuta o'zgarmaydi; admin yo'li faqat admin sessiyasi bilan, ikki marta bosish — bitta so'rov.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createLive } = require('../server/live');
const { createLiveTester } = require('../server/live/tester');
const { createAdminApi } = require('../server/admin');

const DAY = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const PARAMS = { country: 'my', date: DAY, nights: '7', adults: '2', window: '0', from: 'tas' };

function makeLive(tours, { ops = ['a', 'b', 'c'], config = {}, siteWaitMs } = {}) {
  const live = createLive({
    sendJson: () => {}, env: {}, refreshMs: 0, siteWaitMs,
    operators: ops.map(id => ({ id, search: 'https://' + id + '.example/search_tour' })),
    searches: { tours, hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] }) },
    config: Object.assign({ globalConcurrency: 4, operatorConcurrency: 1, maxQueue: 50, perClientRate: 1000, globalRate: 1000, tourTickets: false }, config)
  });
  return live;
}
// Kompas Langkawi kabi: bitta mehmonxonada ikki tarif (PROMO / BLOCK), "6+1", kasrli summa
const kompasOffers = (opId) => [
  { opId, hotel: 'Malibest Resort', city: 'Langkawi', checkIn: DAY, depDate: DAY, nights: 7, hotelNights: 6, room: 'Roadside Twin', meal: 'BB', tariff: 'PROMO', price: 1335.5, avail: 'ok', seats: 'ok' },
  { opId, hotel: 'Malibest Resort', city: 'Langkawi', checkIn: DAY, depDate: DAY, nights: 7, hotelNights: 6, room: 'DBL', meal: 'BB', tariff: 'BLOCK', price: 1395, avail: 'ok', seats: 'ok' }
];

test('single test calls exactly one operator; price, currency and tariffs are unchanged', async t => {
  const calls = {};
  const live = makeLive(async (op) => {
    calls[op.id] = (calls[op.id] || 0) + 1;
    return { offers: kompasOffers(op.id), stats: { pages: 1, read: 2, parsed: 2, kept: 2, drop: {} } };
  });
  t.after(() => live.stop());
  const r = await live.testOne('tours', 'b', PARAMS);
  assert.deepEqual(calls, { b: 1 }, 'faqat b so\'raldi, a va c ishga tushmadi');
  assert.equal(r.outcome, 'ok');
  assert.equal(r.sent, true);
  assert.equal(r.source, 'operator');
  assert.match(r.searchId, /^[a-f0-9]{12}$/);
  assert.deepEqual(r.sample.map(o => [o.tariff, o.price, o.currency, o.hotelNights]), [['PROMO', 1335.5, 'USD', 6], ['BLOCK', 1395, 'USD', 6]]);
  assert.equal(r.stats.read, 2);
  assert.equal(r.stats.returned, 2, 'ko\'rinadiganlar soni');
  assert.equal(r.sent && r.queueMs >= 0 && r.opMs >= 0, true);
  const log = live.searchLog({ limit: 1 })[0];
  assert.equal(log.scope, 'test');
  assert.equal(log.id, r.searchId);
  assert.deepEqual(log.operators.map(o => o.id), ['b']);
  assert.ok(!/password|cookie|login/i.test(JSON.stringify(log)), 'jurnalda maxfiy ma\'lumot yo\'q');
  await assert.rejects(live.testOne('tours', 'nope', PARAMS), e => e.code === 'unknown_operator');
});

test('sequence mode never runs two operators at once; a second start sends nothing', async t => {
  let active = 0, maxActive = 0;
  const order = [];
  const live = makeLive(async (op) => {
    active++; maxActive = Math.max(maxActive, active); order.push(op.id);
    await sleep(40);
    active--;
    return { offers: kompasOffers(op.id) };
  });
  t.after(() => live.stop());
  const tester = createLiveTester({ live });
  const items = ['a', 'b', 'c'].map(op => Object.assign({ op }, PARAMS));
  const started = tester.start(items);
  assert.equal(started.job.mode, 'sequence');
  const again = tester.start(items);
  assert.equal(again.error, 'busy', 'ikkinchi bosish yangi ish boshlamaydi');
  await tester.wait();
  assert.equal(maxActive, 1, 'bir vaqtda faqat bitta operator');
  assert.deepEqual(order, ['a', 'b', 'c']);
  const job = tester.status().job;
  assert.equal(job.running, false);
  job.items.forEach((it, i) => {
    assert.equal(it.status, 'done');
    if (i) assert.ok(it.startedAt >= job.items[i - 1].finishedAt, 'keyingisi oldingisi tugagach boshlandi');
  });
  assert.equal(tester.status().history.length, 3);
  assert.equal(tester.start([{ op: 'zzz', country: 'my', date: DAY, nights: '7', adults: '2' }]).error, 'bad_request', 'noma\'lum operator');
  assert.equal(tester.start([{ op: 'a', country: 'my', date: 'bad', nights: '7', adults: '2' }]).error, 'bad_request', 'noto\'g\'ri sana');
});

test('queue wait is told apart from a slow operator (general search vs single test)', async t => {
  const live = makeLive(async (op) => {
    await sleep(op.id === 'slow' ? 400 : 5);
    return { offers: kompasOffers(op.id) };
  }, { ops: ['slow', 'quick'], config: { globalConcurrency: 1 }, siteWaitMs: 120 });
  t.after(() => live.stop());
  const data = await live.search('tours', PARAMS);
  const by = Object.fromEntries(data.operators.map(o => [o.id, o]));
  // slow navbatdan darhol chiqdi va operator javobini kutib vaqt tugadi; quick navbatda kutib qoldi — operatorga so'rov ketmagan
  assert.equal(by.slow.error, 'timeout');
  assert.equal(by.slow.sent, true);
  assert.ok(by.slow.queueMs < 60 && by.slow.opMs >= 100, JSON.stringify(by.slow));
  assert.equal(by.quick.error, 'queue_timeout');
  assert.equal(by.quick.sent, false);
  assert.equal(by.quick.opMs, 0);
  assert.ok(by.quick.queueMs >= 100, JSON.stringify(by.quick));
  const outcomes = Object.fromEntries(live.searchLog({ limit: 1 })[0].operators.map(o => [o.id, o.outcome]));
  assert.deepEqual(outcomes, { slow: 'timeout', quick: 'queue_timeout' });
  await sleep(600);                                              // fondagi ishlar tugasin
  const single = await live.testOne('tours', 'quick', PARAMS);
  assert.equal(single.outcome, 'ok', 'yakka testda quick ishlaydi — muammo navbatda edi');
  assert.ok(single.queueMs < 60 && single.opMs < 100, JSON.stringify({ q: single.queueMs, o: single.opMs }));
  assert.equal(single.general.outcome, 'queue_timeout', 'shu mezonlardagi umumiy qidiruv bilan solishtiriladi');
});

test('CAPTCHA stops only that operator, no automatic retry; the next operators still run', async t => {
  const calls = {};
  const live = makeLive(async (op) => {
    calls[op.id] = (calls[op.id] || 0) + 1;
    if (op.id === 'cap') throw Object.assign(new Error('captcha'), { code: 'LIVE_VERIFICATION_REQUIRED' });
    return { offers: kompasOffers(op.id) };
  }, { ops: ['cap', 'ok'] });
  t.after(() => live.stop());
  const tester = createLiveTester({ live });
  tester.start([Object.assign({ op: 'cap' }, PARAMS), Object.assign({ op: 'ok' }, PARAMS), Object.assign({ op: 'cap' }, PARAMS, { country: 'tr' })]);
  await tester.wait();
  const [first, second, third] = tester.status().job.items.map(it => it.result);
  assert.equal(first.outcome, 'manual', 'Qo\'lda tekshirish kerak');
  assert.equal(first.sent, true);
  assert.equal(second.outcome, 'ok', 'keyingi operator natija berdi');
  assert.equal(third.outcome, 'manual');
  assert.equal(third.paused, 'captcha');
  assert.equal(third.sent, false, 'pauzada operatorga so\'rov yuborilmadi');
  assert.deepEqual(calls, { cap: 1, ok: 1 }, 'CAPTCHA operatoriga qayta so\'rov ketmadi');
});

test('admin route: only the admin session starts a test; a double click is one request', async () => {
  let calls = 0;
  const live = makeLive(async (op) => { calls++; await sleep(30); return { offers: kompasOffers(op.id) }; });
  const tester = createLiveTester({ live });
  const api = createAdminApi({
    db: null, password: 'Test-Admin-Pass-2026', notify: () => {}, accounts: {}, live, liveTester: tester,
    readBody: async (req) => JSON.stringify(req.body),
    sendJson: (res, status, body) => { res.statusCode = status; res.body = body; res.emit('finish'); }
  });
  const call = async (method, route, { body, cookie } = {}) => {
    const req = { method, body, headers: { 'content-type': 'application/json', cookie: cookie || '' }, socket: { remoteAddress: '203.0.113.7' } };
    const res = Object.assign(new EventEmitter(), { statusCode: 0, body: null, headers: {}, setHeader(k, v) { this.headers[k] = v; } });
    await api.handle(req, res, '/api/admin' + route, new URL('http://x/api/admin' + route));
    return res;
  };
  const items = [Object.assign({ op: 'a' }, PARAMS)];
  assert.equal((await call('GET', '/live-test')).statusCode, 401);
  assert.equal((await call('POST', '/live-test', { body: { items } })).statusCode, 401, 'kirmagan xodim sinov boshlay olmaydi');
  const login = await call('POST', '/login', { body: { password: 'Test-Admin-Pass-2026' } });
  const cookie = String(login.headers['Set-Cookie']).split(';')[0];
  const [one, two] = await Promise.all([call('POST', '/live-test', { body: { items }, cookie }), call('POST', '/live-test', { body: { items }, cookie })]);
  assert.deepEqual([one.statusCode, two.statusCode].sort(), [202, 409], 'ikki marta bosish — bitta ish');
  assert.equal((await call('POST', '/live-test', { body: { items: [{ op: 'a' }] }, cookie })).statusCode, 409, 'ish tugamaguncha yangi ish yo\'q');
  await tester.wait();
  assert.equal(calls, 1, 'operatorga bitta so\'rov');
  assert.equal((await call('POST', '/live-test', { body: { items: [{ op: 'a' }] }, cookie })).statusCode, 400, 'mezonsiz element rad etiladi');
  const st = await call('GET', '/live-test', { cookie });
  assert.equal(st.statusCode, 200);
  assert.equal(st.body.history[0].result.outcome, 'ok');
  live.stop();
});
