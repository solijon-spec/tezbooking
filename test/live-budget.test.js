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
