'use strict';

// Bazadan berish (dbFreshMs) va rejali yig'ish (prefetch): operatorga so'rovlar kam va bir tekis
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBudget } = require('../server/live/budget');
const { createLive } = require('../server/live');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MIN = 60000;
const CONFIG = { globalConcurrency: 4, operatorConcurrency: 2, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false };
const iso = (ms) => new Date(ms + 5 * 3600000).toISOString().slice(0, 10);   // Toshkent sanasi

function setup({ prefetch = null, dbFreshMs = 60 * MIN, budget = null, sells = () => true } = {}) {
  let clock = Date.parse('2026-12-02T07:00:00Z');
  const calls = [];
  const live = createLive({
    sendJson: () => {}, now: () => clock, env: {}, refreshMs: 0, dbFreshMs, prefetch, budget,
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }, { id: 'pegas', search: 'https://b.example/', adapter: 'pegas' }],
    searches: {
      tours: async (op, q) => {
        calls.push(op.id + ' ' + q.country + ' ' + q.date);
        if (!sells(op, q)) return { offers: [], note: 'no_country' };
        return { offers: [{ opId: op.id, hotel: 'H ' + op.id, checkIn: q.date, nights: q.nights, price: 1000, avail: 'ok' }] };
      },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    },
    config: CONFIG
  });
  return { live, calls, tick: (ms) => { clock += ms; }, now: () => clock };
}

test('a search answered within the last hour is served from the database — no new operator request', async () => {
  const s = setup();
  const params = { country: 'tr', date: '2026-12-10', nights: '7', adults: '2', window: '3' };
  const first = await s.live.searchOne('tours', 'kompas', params);
  assert.strictEqual(first.status, 'ok');
  s.tick(30 * MIN);
  const again = await s.live.searchOne('tours', 'kompas', params);
  assert.strictEqual(s.calls.length, 1, 'served from the database');
  assert.strictEqual(again.offers.length, 1);
  assert.strictEqual(again.dbAt, Date.parse('2026-12-02T07:00:00Z'), 'real fetch time is reported');
  s.tick(31 * MIN);
  await s.live.searchOne('tours', 'kompas', params);
  assert.strictEqual(s.calls.length, 2, 'older than an hour — asked again');
  s.live.stop();
});

test('a big answer (1000 packages) is served from the database in full, not cut to the cheapest few hundred', async () => {
  let clock = Date.parse('2026-12-02T07:00:00Z');
  let calls = 0;
  const live = createLive({
    sendJson: () => {}, now: () => clock, env: {}, refreshMs: 0, dbFreshMs: 60 * MIN,
    operators: [{ id: 'pegas', search: 'https://b.example/', adapter: 'pegas' }],
    searches: {
      tours: async () => { calls++; return { offers: Array.from({ length: 1000 }, (_, i) => ({ opId: 'pegas', hotel: 'H' + i, checkIn: '2026-12-10', nights: 7, price: 500 + i, avail: 'ok' })) }; },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    },
    config: CONFIG
  });
  const params = { country: 'tr', date: '2026-12-10', nights: '7', adults: '2', window: '3' };
  assert.strictEqual((await live.searchOne('tours', 'pegas', params)).offers.length, 1000);
  clock += 10 * MIN;
  const again = await live.searchOne('tours', 'pegas', params);
  assert.strictEqual(calls, 1, 'second answer from the database');
  assert.strictEqual(again.offers.length, 1000);
  assert.strictEqual(again.offers[0].price, 500, 'cheapest first');
  live.stop();
});

test('a dead site (3 timeouts in a row) is not waited for 10 minutes; other operators answer at once', async () => {
  let clock = Date.parse('2026-12-02T07:00:00Z');
  let malvaCalls = 0;
  const live = createLive({
    sendJson: () => {}, now: () => clock, env: {}, refreshMs: 0,
    operators: [{ id: 'malva', search: 'https://m.example/search_tour' }],
    searches: {
      tours: async () => { malvaCalls++; throw Object.assign(new Error('timeout'), { name: 'AbortError' }); },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    },
    config: CONFIG
  });
  const params = (d) => ({ country: 'tr', date: d, nights: '7', adults: '2', window: '0' });
  for (const d of ['2026-12-10', '2026-12-11', '2026-12-12']) assert.strictEqual((await live.searchOne('tours', 'malva', params(d))).error, 'timeout');
  assert.strictEqual(malvaCalls, 3);
  const skipped = await live.searchOne('tours', 'malva', params('2026-12-13'));
  // Pauzadagi sayt: "vaqt tugadi" emas — so'rov yuborilmagani aniq ko'rinadi
  assert.strictEqual(skipped.error, 'site_down');
  assert.strictEqual(skipped.sent, false);
  assert.strictEqual(malvaCalls, 3, '4th search does not wait for the dead site');
  clock += 11 * MIN;
  await live.searchOne('tours', 'malva', params('2026-12-14'));
  assert.strictEqual(malvaCalls, 4, 'tried again after 10 minutes');
  live.stop();
});

test('an aged database answer (1–6 h) is returned at once and refreshed in the background', async () => {
  const s = setup();
  const params = { country: 'tr', date: '2026-12-10', nights: '7', adults: '2', window: '3' };
  await s.live.searchOne('tours', 'kompas', params);
  assert.strictEqual(s.calls.length, 1);
  s.tick(2 * 60 * MIN);                                          // 2 soat — eskirgan
  const aged = await s.live.searchOne('tours', 'kompas', params);
  assert.strictEqual(aged.aged, true, 'answered from the aged database entry');
  assert.strictEqual(aged.dbAt, Date.parse('2026-12-02T07:00:00Z'), 'real (old) fetch time is shown');
  await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  assert.strictEqual(s.calls.length, 2, 'fresh copy fetched in the background');
  const fresh = await s.live.searchOne('tours', 'kompas', params);
  assert.ok(!fresh.aged, 'next search gets the refreshed entry');
  assert.strictEqual(s.calls.length, 2);
  s.tick(7 * 60 * MIN);                                          // 7 soat — juda eski: kutib, jonli so'raladi
  const live = await s.live.searchOne('tours', 'kompas', params);
  assert.ok(!live.aged);
  assert.strictEqual(s.calls.length, 3);
  s.live.stop();
});

// 2026-12-10: sayt bazadagi 13:01 natijasida qolib ketdi (yangi qidiruv bosilsa ham). Server eskirgan natijani "aged" deb
// belgilaydi; sayt ~65 s dan keyin fresh=1 bilan qayta so'raydi va fondagi yangi natijani oladi (yangi qidiruv ID bilan).
test('aged answer is flagged for the site; the next fresh search gets the background result with a new search ID', async () => {
  const s = setup();
  const params = { country: 'tr', date: '2026-12-10', nights: '7', adults: '2', window: '0' };
  const first = await s.live.search('tours', params);
  const t0 = s.now();
  s.tick(2 * 60 * MIN);
  const aged = await s.live.search('tours', params, { fresh: true });
  assert.strictEqual(aged.aged, true, 'site is told the answer is old');
  assert.ok(aged.operators.some(o => o.dbAt === t0), 'real (old) fetch time travels with the operator');
  await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  s.tick(66000);
  const next = await s.live.search('tours', params, { fresh: true });
  assert.ok(!next.aged, 'refreshed answer is not aged');
  assert.notStrictEqual(next.searchId, aged.searchId, 'every search has its own ID');
  assert.notStrictEqual(next.searchId, first.searchId);
  assert.ok(next.operators.every(o => !o.dbAt || o.dbAt > t0), 'old fetch time is gone');
  s.live.stop();
});

test('a dead site stays skipped after a restart (state in the budget file)', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-down-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'operator-budget.json');
  let clock = Date.now();
  let calls = 0;
  const make = (budget) => createLive({
    sendJson: () => {}, now: () => clock, env: {}, refreshMs: 0, budget,
    operators: [{ id: 'malva', search: 'https://m.example/search_tour' }],
    searches: { tours: async () => { calls++; throw Object.assign(new Error('t'), { name: 'AbortError' }); }, hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] }) },
    config: CONFIG
  });
  // Sanalar haqiqiy soatga nisbatan kelajakda (qattiq 2026-12-10 shu kuni o'tmishga aylanib, so'rov rad etilardi)
  const day = (n) => new Date(clock + n * 86400000).toISOString().slice(0, 10);
  const first = make(createBudget({ env: { LIVE_OP_MIN_GAP_MS: '0' }, file, now: () => clock }));
  for (const d of [day(10), day(11), day(12)]) await first.searchOne('tours', 'malva', { country: 'tr', date: d, nights: '7', adults: '2', window: '0' });
  first.stop();
  await new Promise(r => setTimeout(r, 1200));                     // budget fayli yozilsin
  const second = make(createBudget({ env: { LIVE_OP_MIN_GAP_MS: '0' }, file, now: () => clock }));   // "deploy"
  const r = await second.searchOne('tours', 'malva', { country: 'tr', date: day(13), nights: '7', adults: '2', window: '0' });
  assert.strictEqual(r.error, 'site_down');
  assert.strictEqual(calls, 3, 'not asked again after restart');
  second.stop();
});

test('"does not sell this country" is remembered too — the operator is not asked again within the hour', async () => {
  const s = setup({ sells: (op, q) => q.country !== 'mv' });
  const params = { country: 'mv', date: '2026-12-10', nights: '7', adults: '2', window: '3' };
  assert.strictEqual((await s.live.searchOne('tours', 'kompas', params)).status, 'no_country');
  s.tick(10 * MIN);
  assert.strictEqual((await s.live.searchOne('tours', 'kompas', params)).status, 'no_country');
  assert.strictEqual(s.calls.length, 1);
  s.live.stop();
});

test('prefetch: each operator gets one planned search per its share of the limit; the site then gets it from the database', async () => {
  const budget = createBudget({ env: { LIVE_OP_MIN_GAP_MS: '0', LIVE_QUIET_HOURS: 'off' } });
  const s = setup({ budget, prefetch: { countries: ['tr', 'ae'], centers: [7], tickMs: 0 } });
  const today = iso(s.now());
  const week = new Date(Date.parse(today + 'T00:00:00Z') + 7 * 86400000).toISOString().slice(0, 10);
  assert.strictEqual(await s.live.prefetchTick(), 2);
  assert.deepStrictEqual(s.calls.sort(), ['kompas tr ' + week, 'pegas tr ' + week]);
  assert.strictEqual(await s.live.prefetchTick(), 0, 'not again right away');
  // Kompas (SAMO, limit 40): 40 × 0.35 / 8 = 1 qidiruv soatiga; Pegas — 4 soatiga → 15 daqiqada bitta
  s.tick(16 * MIN);
  assert.strictEqual(await s.live.prefetchTick(), 1);
  assert.ok(s.calls.includes('pegas ae ' + week));
  s.tick(30 * MIN);
  assert.strictEqual(await s.live.prefetchTick(), 0, 'kompas waits a full hour');
  s.tick(15 * MIN);
  assert.strictEqual(await s.live.prefetchTick(), 1, 'kompas after an hour (pegas has nothing stale left)');
  assert.ok(s.calls.includes('kompas ae ' + week));

  const before = s.calls.length;
  // 'ae' — ikkala operatorda ham oxirgi soat ichida olingan (dbFreshMs = 1 soat)
  const site = await s.live.search('tours', { country: 'ae', date: week, nights: '7', adults: '2', window: '0', children: '', from: 'tas' });
  assert.strictEqual(s.calls.length, before, 'the site search is served from the database');
  assert.strictEqual(site.offers.length, 2);
  const st = s.live.prefetchStats().operators.find(o => o.id === 'kompas');
  assert.deepStrictEqual({ fresh: st.fresh, perHour: st.perHour }, { fresh: 2, perHour: 1 });
  s.live.stop();
});

test('prefetch skips an operator in a CAPTCHA pause or without enough hourly limit, and countries it does not sell', async () => {
  const budget = createBudget({ env: { LIVE_OP_MIN_GAP_MS: '0', LIVE_QUIET_HOURS: 'off' } });
  const s = setup({ budget, prefetch: { countries: ['mv', 'tr'], centers: [7], tickMs: 0, perHour: 60 }, sells: (op, q) => q.country !== 'mv' });
  budget.onCaptcha('kompas');                                   // pauzada
  assert.strictEqual(await s.live.prefetchTick(), 1);
  assert.ok(s.calls.every(c => c.startsWith('pegas')), 'kompas is paused — not asked');
  assert.ok(s.calls[0].startsWith('pegas mv'));
  s.tick(2 * MIN);
  await s.live.prefetchTick();
  assert.ok(s.calls[1].startsWith('pegas tr'), 'mv is skipped after "no_country"');
  assert.deepStrictEqual(s.live.prefetchStats().operators.find(o => o.id === 'pegas').skipped, ['mv']);
  s.live.stop();

  const b2 = createBudget({ env: { LIVE_OP_MIN_GAP_MS: '0', LIVE_OP_REQ_PER_HOUR: '10', LIVE_QUIET_HOURS: 'off' } });
  for (let i = 0; i < 8; i++) b2.take('kompas');                // soatlik limitdan 2 tasi qoldi — bitta qidiruvga yetmaydi
  const s2 = setup({ budget: b2, prefetch: { countries: ['tr'], centers: [7], tickMs: 0 } });
  await s2.live.prefetchTick();
  assert.ok(!s2.calls.some(c => c.startsWith('kompas')), 'not enough limit left — users keep it');
  s2.live.stop();
});

test('after a deploy that changes the search logic, results saved by the older logic are fetched again (but still shown if the operator then blocks)', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-gen-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'live-last-good.db');
  let mode = 'old';
  const calls = [];
  const make = () => createLive({
    sendJson: () => {}, env: { LIVE_STALE_FALLBACK: '1' }, refreshMs: 0, dbFreshMs: 60 * MIN, lastGoodFile: file,
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }],
    searches: {
      tours: async (op, q) => {
        calls.push(mode);
        if (mode === 'captcha') throw Object.assign(new Error('captcha'), { code: 'LIVE_VERIFICATION_REQUIRED' });
        return { offers: [{ opId: op.id, hotel: 'H ' + mode, checkIn: q.date, nights: q.nights, price: mode === 'old' ? 1300 : 1100, avail: 'ok' }] };
      },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    },
    config: CONFIG
  });
  const date = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
  const params = { country: 'ae', date, nights: '7', adults: '2', window: '0', children: '', from: 'tas' };
  const { DatabaseSync } = require('node:sqlite');
  const oldGen = () => { const db = new DatabaseSync(file); db.exec("UPDATE last_good SET data = json_remove(data, '$.v')"); db.close(); };

  const a = make();
  await a.search('tours', params);                       // eski mantiq bilan olingan natija bazada
  a.stop();
  oldGen();

  mode = 'new';
  const b = make();                                       // deploy: yangi mantiq
  const r1 = await b.search('tours', params);
  assert.deepEqual(calls, ['old', 'new'], 'the old-generation result is not served as fresh — the operator is asked again');
  assert.equal(r1.offers[0].price, 1100);
  b.stop();

  oldGen();
  mode = 'captcha';
  const c = make();
  const r2 = await c.search('tours', params);
  assert.equal(r2.offers[0].price, 1100, 'operator blocked: the saved result is still shown');
  assert.ok(r2.operators[0].stale, 'marked as stale');
  c.stop();
});

test('recheck one operator (op + page=1): only that operator is asked, and the next normal search takes it from the database', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-recheck-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let fail = true;
  const calls = [];
  const make = () => createLive({
    sendJson: () => {}, env: {}, refreshMs: 0, dbFreshMs: 60 * MIN, lastGoodFile: path.join(dir, 'lg.db'),
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }, { id: 'pegas', search: 'https://b.example/search_tour' }],
    searches: {
      tours: async (op, q) => {
        calls.push(op.id);
        if (op.id === 'kompas' && fail) throw Object.assign(new Error('down'), { code: 'LIVE_UPSTREAM_STATUS' });
        return { offers: [{ opId: op.id, hotel: 'H', checkIn: q.date, nights: q.nights, price: 1000, avail: 'ok' }] };
      },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    },
    config: CONFIG
  });
  const date = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
  const params = { country: 'ae', date, nights: '7', adults: '2', window: '0', children: '', from: 'tas' };
  const a = make();
  const first = await a.search('tours', params);
  assert.equal(first.operators.find(o => o.id === 'kompas').status, 'error');
  fail = false;
  calls.length = 0;
  const re = await a.search('tours', Object.assign({ op: 'kompas', page: '1' }, params));
  assert.deepEqual(re.operators.map(o => [o.id, o.status]), [['kompas', 'ok']], 'only the failed operator is asked again');
  assert.deepEqual(calls, ['kompas']);
  a.stop();
  calls.length = 0;
  const b = make();                                           // keyingi oddiy qidiruv (masalan boshqa foydalanuvchi)
  const again = await b.search('tours', params);
  assert.equal(again.operators.find(o => o.id === 'kompas').status, 'ok');
  assert.deepEqual(calls, [], 'both come from the database — kompas is not asked a second time');
  b.stop();
});

test('a result cut short by an operator error (incomplete) counts as fresh for 10 minutes only, not an hour', async t => {
  let clock = Date.parse('2026-12-02T07:00:00Z');
  const calls = [];
  const live = createLive({
    sendJson: () => {}, now: () => clock, env: {}, refreshMs: 0, dbFreshMs: 60 * MIN,
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }],
    searches: {
      tours: async (op, q) => { calls.push(op.id); return { offers: [{ opId: op.id, hotel: 'H', checkIn: q.date, nights: q.nights, price: 1000, avail: 'ok' }], incomplete: true }; },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    },
    config: CONFIG
  });
  t.after(() => live.stop());
  const params = { country: 'tr', date: '2026-12-10', nights: '7', adults: '2', window: '0' };
  await live.searchOne('tours', 'kompas', params);
  clock += 9 * MIN;
  await live.searchOne('tours', 'kompas', params);
  assert.equal(calls.length, 1, 'within 10 minutes — from the database');
  clock += 2 * MIN;
  await live.searchOne('tours', 'kompas', params);
  assert.equal(calls.length, 2, 'after 10 minutes the operator is asked again (a complete answer would be kept for an hour)');
});
