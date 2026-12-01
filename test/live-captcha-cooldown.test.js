'use strict';

// Operator CAPTCHA so'ragach unga cooldown davomida so'rov yuborilmaydi (IP "robot" holatida qolmasin), boshqalar ishlayveradi
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLive } = require('../server/live');

test('after a CAPTCHA the operator is not queried again until the cooldown ends; other operators are unaffected', async () => {
  let t = Date.parse('2026-12-01T10:00:00Z');
  const calls = { kompas: 0, prestige: 0 };
  let captcha = true;
  const live = createLive({
    sendJson: () => {},
    now: () => t,
    env: {},
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }, { id: 'prestige', search: 'https://b.example/search_tour' }],
    searches: {
      tours: async (op) => {
        calls[op.id]++;
        if (op.id === 'kompas' && captcha) throw Object.assign(new Error('captcha'), { code: 'LIVE_VERIFICATION_REQUIRED' });
        return { offers: [{ opId: op.id, hotel: 'H', checkIn: '2026-12-10', nights: 7, price: 1000, avail: 'ok' }] };
      },
      hotels: async () => ({ offers: [] }),
      flights: async () => ({ offers: [] })
    },
    config: { globalConcurrency: 4, operatorConcurrency: 2, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false },
    refreshMs: 0,
    captchaCooldownMs: 20 * 60000
  });
  const params = { country: 'tr', date: '2026-12-10', nights: '7', adults: '2', window: '0' };

  let r = await live.searchOne('tours', 'kompas', params);
  assert.strictEqual(r.error, 'verification_required');
  assert.strictEqual(calls.kompas, 1);

  t += 5 * 60000;
  r = await live.searchOne('tours', 'kompas', params);
  assert.strictEqual(r.error, 'verification_required', 'still reported as needing verification');
  assert.strictEqual(calls.kompas, 1, 'no request during the cooldown');
  assert.strictEqual((await live.searchOne('tours', 'prestige', params)).status, 'ok', 'other operators keep working');

  captcha = false;
  t += 16 * 60000;
  r = await live.searchOne('tours', 'kompas', params);
  assert.strictEqual(r.status, 'ok', 'retried after the cooldown');
  assert.strictEqual(calls.kompas, 2);
  live.stop();
});
