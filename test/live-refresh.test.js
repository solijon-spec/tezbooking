'use strict';
// Fon yangilash: faol qidiruvlar operatorlardan qayta tortiladi; xato javobda eski narx ko'rsatilmaydi.
const test = require('node:test');
const assert = require('node:assert');
const { createLive } = require('../server/live/index');

const MIN = 60000;
// Qidiruv sanasi doim kelajakda (qattiq sana 2026-12-10 da o'tmishga aylanib, so'rov 400 qaytardi)
const DAY = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
function setup() {
  let clock = Date.parse('2026-11-27T08:00:00Z');
  let round = 0;
  const calls = [];
  const live = createLive({
    sendJson: () => {},
    env: { LIVE_STALE_FALLBACK: '1' },   // bu testlar aynan eski-natija (stale) mexanikasini tekshiradi
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }, { id: 'centrum', search: 'https://b.example/search_tour' }],
    searches: {
      tours: async (op) => {
        calls.push(op.id);
        if (op.id === 'centrum' && round > 0) throw Object.assign(new Error('slow'), { name: 'AbortError' });
        return { offers: [{ opId: op.id, hotel: 'H ' + op.id, checkIn: '2026-12-06', nights: 7, price: 1000 + round, avail: 'ok' }] };
      },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    },
    config: { globalConcurrency: 4, operatorConcurrency: 2, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false },
    now: () => clock, siteWaitMs: 1000, refreshMs: 5 * MIN, activeMs: 30 * MIN
  });
  live.stop();
  return { live, calls, tick: (ms) => { clock += ms; }, next: () => { round++; } };
}
const params = { country: 'tr', date: '2026-12-06', nights: '7', adults: '2', window: '3' };

test('active search is re-fetched every 5 minutes; failed operator does not keep an old price', async () => {
  const s = setup();
  const first = await s.live.search('tours', params);
  assert.deepStrictEqual(first.offers.map(o => o.price).sort(), [1000, 1000]);
  s.tick(2 * MIN);
  assert.strictEqual(await s.live.refreshTick(), 0, 'not due yet');
  s.next();
  s.tick(3 * MIN);
  assert.strictEqual(await s.live.refreshTick(), 1);
  const again = await s.live.search('tours', params);
  const by = Object.fromEntries(again.offers.map(o => [o.opId, o.price]));
  assert.strictEqual(by.kompas, 1001, 'fresh price from the operator');
  // Javob bermagan operator: oxirgi narx faqat "stale" belgisi bilan (sayt "Oxirgi ma'lumot (vaqt)" deb ko'rsatadi)
  const centrum = again.offers.find(o => o.opId === 'centrum');
  assert.strictEqual(centrum.stale, true, 'failed operator keeps its old price only marked stale');
  assert.ok(!again.offers.find(o => o.opId === 'kompas').stale);
  const st = again.operators.find(o => o.id === 'centrum');
  assert.strictEqual(st.stale, true);
  assert.strictEqual(st.error, 'timeout');
});

test('search nobody looked at for 30 minutes is not background-refreshed', async () => {
  const s = setup();
  await s.live.search('tours', params);
  s.tick(31 * MIN);
  assert.strictEqual(await s.live.refreshTick(), 0);
});

test('agent worker fetches the latest operator price for each task', async () => {
  const s = setup();
  const query = Object.assign({}, params, { date: '2026-12-07' });
  const first = await s.live.searchOne('tours', 'kompas', query);
  assert.strictEqual(first.status, 'ok');
  assert.strictEqual(first.offers[0].price, 1000);
  s.next();
  const before = s.calls.length;
  const fresh = await s.live.searchOne('tours', 'kompas', query);
  assert.strictEqual(s.calls.length, before + 1, 'same task parameters still query the operator again');
  assert.strictEqual(fresh.offers[0].price, 1001);
});

test('fresh page search bypasses cached packages and does not restore old offers after an operator failure', async t => {
  let calls = 0;
  let fail = false;
  let response;
  const live = createLive({
    sendJson: (_res, status, body) => { response = { status, body }; },
    env: { LIVE_STALE_FALLBACK: '1' },   // bu test aynan eski-natija (stale) belgilanishini tekshiradi
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }],
    searches: {
      tours: async () => {
        calls++;
        if (fail) throw Object.assign(new Error('offline'), { name: 'AbortError' });
        return { offers: [{ opId: 'kompas', hotel: 'H Kompas', checkIn: DAY, nights: 7, price: 1000, avail: 'ok' }] };
      },
      hotels: async () => ({ offers: [] }),
      flights: async () => ({ offers: [] })
    },
    config: { globalConcurrency: 4, operatorConcurrency: 2, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false },
    refreshMs: 5 * MIN
  });
  t.after(() => live.stop());

  const request = async fresh => {
    const url = new URL('http://local/api/live/tours?country=tr&date=' + DAY + '&nights=7&adults=2&window=0' + (fresh ? '&fresh=1' : ''));
    await live.handle({ method: 'GET', headers: {}, socket: { remoteAddress: '10.0.0.1' } }, {}, '/api/live/tours', url);
    return response.body;
  };

  const first = await request(false);
  assert.strictEqual(first.offers[0].price, 1000);
  fail = true;
  const refreshed = await request(true);
  assert.strictEqual(calls, 2, 'fresh request reaches the operator instead of using the cache');
  // Operator javob bermasa — oxirgi paketlar ko'rsatiladi, lekin "stale" (eski) deb aniq belgilanadi; yangi deb o'tkazilmaydi
  assert.strictEqual(refreshed.offers.length, 1);
  assert.strictEqual(refreshed.offers[0].stale, true, 'old packages are marked stale, never passed off as fresh');
  assert.strictEqual(refreshed.operators[0].stale, true);
  assert.strictEqual(refreshed.operators[0].error, 'timeout');
  const cachedFailure = await request(false);
  assert.ok(cachedFailure.offers.every(o => o.stale), 'cache holds only the stale-marked copy');
});

test('operator allowlist constrains public and agent searches and rejects unknown IDs', async t => {
  const calls = [];
  const live = createLive({
    sendJson: () => {},
    operators: [
      { id: 'kompas', search: 'https://a.example/search_tour' },
      { id: 'centrum', search: 'https://b.example/search_tour' }
    ],
    searches: {
      tours: async operator => {
        calls.push(operator.id);
        return { offers: [{ opId: operator.id, hotel: 'Hotel', price: 1000, avail: 'ok' }] };
      },
      hotels: async () => ({ offers: [] }),
      flights: async () => ({ offers: [] })
    },
    env: { LIVE_ENABLED_OPERATORS: 'KOMPAS' },
    config: { globalConcurrency: 2, operatorConcurrency: 1, maxQueue: 10, perClientRate: 10, globalRate: 20, tourTickets: false },
    refreshMs: 0
  });
  t.after(() => live.stop());
  // Sana doim kelajakda (qattiq yozilgan sana o'tib ketgach test "bad query" bilan yiqilardi)
  const date = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);

  const result = await live.search('tours', { country: 'tr', date, nights: '7', adults: '2', window: '0' });
  assert.deepStrictEqual(live.OPERATORS.map(operator => operator.id), ['kompas']);
  assert.deepStrictEqual(result.operators.map(operator => operator.id), ['kompas']);
  assert.deepStrictEqual(calls, ['kompas']);
  await assert.rejects(live.searchOne('tours', 'centrum', { country: 'tr', date, nights: '7', adults: '2', window: '0' }), /unknown operator/);
  assert.throws(() => createLive({
    sendJson: () => {},
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }],
    env: { LIVE_ENABLED_OPERATORS: 'unknown' }
  }), /unknown operator IDs/);
});
