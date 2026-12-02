'use strict';

// Dollar kursi (server/fx.js): Markaziy bank javobi, noto'g'ri javobda oldingi/fallback kurs qoladi
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFx } = require('../server/fx');

const reply = (body, ok = true) => async () => ({ ok, status: ok ? 200 : 500, json: async () => body });

test('fx: takes the USD rate from the Central Bank answer', async () => {
  const fx = createFx({ fallback: 12004.48, fetchImpl: reply([{ Ccy: 'USD', Rate: '12077.31', Date: '02.12.2026' }]), now: () => 5 });
  assert.deepStrictEqual(fx.info(), { rate: 12004.48, date: null, source: 'fallback', at: null });
  assert.strictEqual(await fx.refresh(), true);
  assert.deepStrictEqual(fx.info(), { rate: 12077.31, date: '02.12.2026', source: 'cbu', at: 5 });
});

test('fx: a failed or absurd answer keeps the previous rate', async () => {
  let body = [{ Ccy: 'USD', Rate: '12077.31', Date: '02.12.2026' }];
  let ok = true;
  const fx = createFx({ fallback: 12000, fetchImpl: async () => ({ ok, status: ok ? 200 : 503, json: async () => body }) });
  await fx.refresh();
  body = [{ Ccy: 'USD', Rate: '0.5' }];
  assert.strictEqual(await fx.refresh(), false);
  ok = false;
  assert.strictEqual(await fx.refresh(), false);
  assert.strictEqual(fx.info().rate, 12077.31);
  const offline = createFx({ fallback: 12000, fetchImpl: async () => { throw new Error('offline'); } });
  assert.strictEqual(await offline.refresh(), false);
  assert.strictEqual(offline.info().rate, 12000);
});
