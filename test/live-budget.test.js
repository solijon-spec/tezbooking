'use strict';

// Operatorga soatlik so'rov limiti (server/live/budget.js): CAPTCHA'da yarmiga, uzoq CAPTCHA'siz — oshadi
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBudget } = require('../server/live/budget');
const { createLive } = require('../server/live');

const HOUR = 3600000;

test('budget: requests over the hourly limit are refused; the window slides', () => {
  let t = 1e12;
  const b = createBudget({ env: { LIVE_OP_REQ_PER_HOUR: '3', LIVE_OP_REQ_MIN: '1' }, now: () => t });
  assert.ok(b.take('kompas') && b.take('kompas') && b.take('kompas'));
  assert.strictEqual(b.take('kompas'), false, '4th request in the hour is refused');
  assert.ok(b.take('prestige'), 'other operators have their own limit');
  t += HOUR + 1;
  assert.ok(b.take('kompas'), 'allowed again after an hour');
  const s = b.stats().find(x => x.id === 'kompas');
  assert.deepStrictEqual({ hour: s.hour, day: s.day, denied: s.denied }, { hour: 1, day: 4, denied: 1 });
});

test('budget: a CAPTCHA halves the limit once per wave (min 10); 6 quiet hours raise it by 20% (max 120)', () => {
  let t = 1e12;
  const b = createBudget({ env: { LIVE_OP_REQ_PER_HOUR: '40' }, now: () => t });
  b.take('kompas');
  b.onCaptcha('kompas'); b.onCaptcha('kompas');          // bitta qidiruvdagi bir nechta sahifa — bitta to'lqin
  assert.strictEqual(b.stats()[0].limit, 20);
  t += 11 * 60000; b.onCaptcha('kompas');
  assert.strictEqual(b.stats()[0].limit, 10);
  t += 11 * 60000; b.onCaptcha('kompas');
  assert.strictEqual(b.stats()[0].limit, 10, 'never below the minimum');
  assert.strictEqual(b.stats()[0].captchasDay, 4);
  t += 6 * HOUR + 1; b.take('kompas');
  assert.strictEqual(b.stats()[0].limit, 12, '+20% after 6 hours without CAPTCHA');
  assert.strictEqual(b.setLimit('kompas', 500), 120, 'manual limit is clamped to max');
});

test('budget: an operator whose limit was cut spends fewer requests per search', () => {
  const b = createBudget({ env: {} });
  assert.strictEqual(b.pagesFor('kompas', 6), 6, 'normal limit — full search');
  b.onCaptcha('kompas');
  assert.strictEqual(b.pagesFor('kompas', 6), 2, 'limit was halved — only the cheapest pages');
  assert.strictEqual(b.pagesFor('prestige', 6), 6, 'others are not affected');
});

test('budget: limits and CAPTCHA history survive a restart (file)', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-budget-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'operator-budget.json');
  const b = createBudget({ env: {}, file });
  b.take('kompas'); b.onCaptcha('kompas');
  await new Promise(r => setTimeout(r, 1200));
  const again = createBudget({ env: {}, file });
  again.take('kompas');
  const s = again.stats().find(x => x.id === 'kompas');
  assert.strictEqual(s.limit, 20);
  assert.strictEqual(s.captchasDay, 1);
});

test('live: an operator skipped because of its limit keeps its previous packages on background refresh', async () => {
  let t = Date.parse('2026-12-02T10:00:00Z');
  let throttled = false;
  const live = createLive({
    sendJson: () => {}, now: () => t, env: {},
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }, { id: 'prestige', search: 'https://b.example/search_tour' }],
    searches: {
      tours: async (op) => {
        if (op.id === 'kompas' && throttled) throw Object.assign(new Error('budget'), { code: 'LIVE_BUDGET' });
        return { offers: [{ opId: op.id, hotel: 'H ' + op.id, checkIn: '2026-12-10', nights: 7, price: throttled ? 1100 : 1000, avail: 'ok' }] };
      },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    },
    config: { globalConcurrency: 4, operatorConcurrency: 2, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false },
    refreshMs: 5 * 60000
  });
  const params = { country: 'tr', date: '2026-12-10', nights: '7', adults: '2', window: '0' };
  const first = await live.search('tours', params);
  assert.strictEqual(first.offers.length, 2);
  throttled = true;
  t += 5 * 60000;
  assert.strictEqual(await live.refreshTick(), 1);
  const after = await live.search('tours', params);
  const byOp = Object.fromEntries(after.offers.map(o => [o.opId, o.price]));
  assert.deepStrictEqual(byOp, { kompas: 1000, prestige: 1100 }, 'kompas keeps its old packages, prestige refreshed');
  assert.strictEqual(after.operators.find(s => s.id === 'kompas').status, 'ok');
  live.stop();
});

test('budget: pace() spaces requests to one operator by the minimum gap; other operators are not delayed', async (t) => {
  // pace() taymeri unref qilingan (server jarayonini ushlab turmasin) — testda hodisalar sikli ochiq tursin
  const keep = setInterval(() => {}, 1000); t.after(() => clearInterval(keep));
  const b = createBudget({ env: { LIVE_OP_MIN_GAP_MS: '120' } });
  const t0 = Date.now();
  await b.pace('kompas'); await b.pace('kompas'); await b.pace('kompas');
  assert.ok(Date.now() - t0 >= 220, '3 requests need at least 2 gaps');
  const t1 = Date.now();
  await b.pace('prestige');
  assert.ok(Date.now() - t1 < 60, 'another operator goes at once');
  const off = createBudget({ env: { LIVE_OP_MIN_GAP_MS: '0' } });
  const t2 = Date.now();
  await off.pace('x'); await off.pace('x');
  assert.ok(Date.now() - t2 < 60, "'0' disables pacing");
});

test('live: when an operator later blocks (CAPTCHA / limit / timeout), the last good packages are shown, marked stale', async () => {
  let t = Date.parse('2026-12-02T10:00:00Z');
  let mode = 'ok';
  const live = createLive({
    sendJson: () => {}, now: () => t, env: {}, refreshMs: 0, captchaCooldownMs: 20 * 60000,
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }, { id: 'prestige', search: 'https://b.example/search_tour' }],
    searches: {
      tours: async (op) => {
        if (op.id === 'kompas' && mode === 'captcha') throw Object.assign(new Error('captcha'), { code: 'LIVE_VERIFICATION_REQUIRED' });
        if (op.id === 'kompas' && mode === 'budget') throw Object.assign(new Error('budget'), { code: 'LIVE_BUDGET' });
        return { offers: [{ opId: op.id, hotel: 'H ' + op.id, checkIn: '2026-12-10', nights: 7, price: 1000, avail: 'ok' }] };
      },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    },
    config: { globalConcurrency: 4, operatorConcurrency: 2, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false }
  });
  const params = { country: 'tr', date: '2026-12-10', nights: '7', adults: '2', window: '0' };
  const first = await live.searchOne('tours', 'kompas', params);
  assert.strictEqual(first.status, 'ok');
  assert.ok(!first.stale);

  mode = 'budget'; t += 60000;
  const throttled = await live.searchOne('tours', 'kompas', params);
  assert.strictEqual(throttled.status, 'ok');
  assert.strictEqual(throttled.stale, true);
  assert.strictEqual(throttled.staleAt, Date.parse('2026-12-02T10:00:00Z'));
  assert.strictEqual(throttled.offers.length, 1);
  assert.strictEqual(throttled.offers[0].stale, true);

  mode = 'captcha'; t += 60000;
  const blocked = await live.searchOne('tours', 'kompas', params);
  assert.strictEqual(blocked.stale, true, 'CAPTCHA — old packages still shown');
  assert.strictEqual(blocked.error, 'verification_required', 'the reason is kept for the panel');

  const other = await live.searchOne('tours', 'kompas', Object.assign({}, params, { date: '2026-12-20' }));
  assert.notStrictEqual(other.status, 'ok', 'a query never answered before has nothing old to show');

  t += 25 * 3600000;
  const tooOld = await live.searchOne('tours', 'kompas', params);
  assert.ok(!tooOld.stale, 'data older than 24 hours is not shown');
  live.stop();
});

test('live: last good packages survive a restart (file), so a blocked operator still shows them', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-lastgood-'));
  const file = path.join(dir, 'live-last-good.db');
  let clock = Date.parse('2026-12-02T10:00:00Z');
  let blocked = false;
  const make = () => createLive({
    sendJson: () => {}, now: () => clock, env: {}, refreshMs: 0, lastGoodFile: file,
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }],
    searches: {
      tours: async () => {
        if (blocked) throw Object.assign(new Error('captcha'), { code: 'LIVE_VERIFICATION_REQUIRED' });
        return { offers: [{ opId: 'kompas', hotel: 'H Kompas', checkIn: '2026-12-10', nights: 7, price: 1000, avail: 'ok' }] };
      },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    },
    config: { globalConcurrency: 4, operatorConcurrency: 2, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false }
  });
  const params = { country: 'tr', date: '2026-12-10', nights: '7', adults: '2', window: '0' };
  const first = make();
  assert.strictEqual((await first.searchOne('tours', 'kompas', params)).status, 'ok');
  first.stop();
  blocked = true; clock += 30 * 60000;
  const again = make();                                  // "deploy" — yangi jarayon
  const r = await again.searchOne('tours', 'kompas', params);
  again.stop();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.strictEqual(r.stale, true);
  assert.strictEqual(r.offers[0].price, 1000);
  assert.strictEqual(r.staleAt, Date.parse('2026-12-02T10:00:00Z'));
});

test('budget: the pause doubles with each CAPTCHA in a row (20 → 40 → 80 min, max 6 h) and resets after a good answer', () => {
  let t = 1e12;
  const b = createBudget({ env: {}, now: () => t });
  const base = 20 * 60000;
  assert.strictEqual(b.pauseMs('kompas', base), base, 'no CAPTCHA yet — base pause');
  b.onCaptcha('kompas'); b.onCaptcha('kompas');               // bitta to'lqin
  assert.strictEqual(b.pauseMs('kompas', base), base);
  t += 21 * 60000; b.onCaptcha('kompas');
  assert.strictEqual(b.pauseMs('kompas', base), 2 * base);
  t += 41 * 60000; b.onCaptcha('kompas');
  assert.strictEqual(b.pauseMs('kompas', base), 4 * base);
  for (let i = 0; i < 6; i++) { t += 11 * 60000; b.onCaptcha('kompas'); }
  assert.strictEqual(b.pauseMs('kompas', base), 6 * HOUR, 'capped at 6 hours');
  b.onSuccess('kompas');
  assert.strictEqual(b.pauseMs('kompas', base), base, 'a good answer resets it');
});

test('live: the next try after a CAPTCHA waits longer each time (no retry every 20 minutes)', async () => {
  let t = Date.parse('2026-12-02T10:00:00Z');
  let calls = 0;
  const budget = createBudget({ env: { LIVE_OP_MIN_GAP_MS: '0' }, now: () => t });
  const live = createLive({
    sendJson: () => {}, now: () => t, env: {}, budget, captchaCooldownMs: 20 * 60000, refreshMs: 0,
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }],
    searches: { tours: async (op) => { calls++; budget.onCaptcha(op.id); throw Object.assign(new Error('c'), { code: 'LIVE_VERIFICATION_REQUIRED' }); },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] }) },
    config: { globalConcurrency: 4, operatorConcurrency: 2, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false }
  });
  const params = { country: 'tr', date: '2026-12-10', nights: '7', adults: '2', window: '0' };
  await live.searchOne('tours', 'kompas', params);              // 1-CAPTCHA → 20 daqiqa
  t += 21 * 60000; await live.searchOne('tours', 'kompas', params);   // 2-CAPTCHA → 40 daqiqa
  assert.strictEqual(calls, 2);
  t += 21 * 60000; await live.searchOne('tours', 'kompas', params);
  assert.strictEqual(calls, 2, 'still paused 21 minutes after the 2nd CAPTCHA');
  t += 20 * 60000; await live.searchOne('tours', 'kompas', params);
  assert.strictEqual(calls, 3, 'tried again after 40 minutes');
  live.stop();
});

test('live: a blocked operator shows saved packages from nearby searches whose dates fall in the requested window', async () => {
  let t = Date.parse('2026-12-02T10:00:00Z');
  let blocked = false;
  const live = createLive({
    sendJson: () => {}, now: () => t, env: {}, refreshMs: 0,
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }],
    searches: {
      tours: async (op, q) => {
        if (blocked) throw Object.assign(new Error('c'), { code: 'LIVE_VERIFICATION_REQUIRED' });
        const day = (d) => ({ opId: 'kompas', hotel: 'H ' + d, checkIn: d, nights: 7, price: 900 + Number(d.slice(8)), avail: 'ok' });
        return { offers: ['2026-12-09', '2026-12-12', '2026-12-15'].map(day) };
      },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    },
    config: { globalConcurrency: 4, operatorConcurrency: 2, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false }
  });
  await live.searchOne('tours', 'kompas', { country: 'tr', date: '2026-12-12', nights: '7', adults: '2', window: '3' });
  blocked = true; t += 60000;
  const r = await live.searchOne('tours', 'kompas', { country: 'tr', date: '2026-12-09', nights: '7', adults: '2', window: '3' });
  assert.strictEqual(r.stale, true);
  assert.deepStrictEqual(r.offers.map(o => o.checkIn), ['2026-12-09', '2026-12-12'], 'only dates inside 6..12 Dec');
  const otherNights = await live.searchOne('tours', 'kompas', { country: 'tr', date: '2026-12-09', nights: '10', adults: '2', window: '3' });
  assert.ok(!otherNights.stale, 'different nights — not mixed in');
  live.stop();
});

test('live: after a restart, an operator that hit CAPTCHA recently (budget file) is still paused — no new request', async () => {
  let t = Date.parse('2026-12-02T10:00:00Z');
  let calls = 0;
  const budget = createBudget({ env: {}, now: () => t });
  budget.onCaptcha('kompas');                      // oldingi jarayonda CAPTCHA bo'lgan (fayldan tiklangan holat)
  t += 5 * 60000;
  const live = createLive({
    sendJson: () => {}, now: () => t, env: {}, budget, captchaCooldownMs: 20 * 60000, refreshMs: 0,
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }],
    searches: { tours: async () => { calls++; return { offers: [] }; }, hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] }) },
    config: { globalConcurrency: 4, operatorConcurrency: 2, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false }
  });
  const params = { country: 'tr', date: '2026-12-10', nights: '7', adults: '2', window: '0' };
  const r = await live.searchOne('tours', 'kompas', params);
  assert.strictEqual(r.error, 'verification_required');
  assert.strictEqual(calls, 0, 'no request during the remembered pause');
  t += 16 * 60000;
  await live.searchOne('tours', 'kompas', params);
  assert.strictEqual(calls, 1, 'tried again after the pause');
  live.stop();
});
