'use strict';

// Agent yo'li tezlik chegarasi (server/live/agent-pace.js): limitga yetmasdan oldin dam, minGap, oyna, cooldown.
// CAPTCHA'ni yechmaydi — faqat so'rovni kamaytiradi.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgentPace } = require('../server/live/agent-pace');

// boshqariladigan soat
function clock(start = 1_000_000) { let t = start; return { now: () => t, adv: (ms) => { t += ms; } }; }

test('agent-pace: minGap ketma-ket so\'rovlarni biroz oraliq bilan o\'tkazadi', () => {
  const c = clock();
  const p = createAgentPace({ now: c.now, minGapMs: 500, softMax: 100, windowMs: 60000, cooldownMs: 10000 });
  assert.equal(p.gate('A:kompas').ok, true); p.record('A:kompas');
  assert.equal(p.gate('A:kompas').ok, false, 'darhol ketma-ket — minGap');
  c.adv(500);
  assert.equal(p.gate('A:kompas').ok, true, 'oraliqdan keyin ruxsat');
});

test('agent-pace: har firma × operator alohida hisoblanadi', () => {
  const c = clock();
  const p = createAgentPace({ now: c.now, minGapMs: 1000, softMax: 100, windowMs: 60000 });
  p.record('A:kompas');
  assert.equal(p.gate('A:kompas').ok, false, 'A/kompas — gap');
  assert.equal(p.gate('B:kompas').ok, true, 'boshqa firma — alohida');
  assert.equal(p.gate('A:pegas').ok, true, 'boshqa operator — alohida');
});

test('agent-pace: oynadagi softMax ga yetganda operator cooldownга o\'tadi', () => {
  const c = clock();
  const p = createAgentPace({ now: c.now, minGapMs: 0, softMax: 3, windowMs: 10000, cooldownMs: 5000 });
  for (let i = 0; i < 3; i++) { assert.equal(p.gate('A:kompas').ok, true, 'oldingi 3 ta ok'); p.record('A:kompas'); }
  const blocked = p.gate('A:kompas');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'window');
  assert.ok(blocked.retryAt > c.now(), 'cooldown vaqti belgilandi');
  // cooldown ichida — hali yo'q
  c.adv(4000);
  assert.equal(p.gate('A:kompas').ok, false, 'cooldown ichida');
  // cooldown tugagach va oyna bo'shagach — yana ruxsat
  c.adv(7000);   // jami 11s — windowMs 10s dan oshdi, eski yozuvlar tushdi
  assert.equal(p.gate('A:kompas').ok, true, 'dam va oynadan keyin davom etadi');
});

test('agent-pace: oyna siljiydi — eski so\'rovlar hisobdan chiqadi', () => {
  const c = clock();
  const p = createAgentPace({ now: c.now, minGapMs: 0, softMax: 2, windowMs: 1000, cooldownMs: 100 });
  p.record('A:kompas'); c.adv(600); p.record('A:kompas');
  assert.equal(p.gate('A:kompas').ok, false, '1s ichida 2 ta — to\'ldi');
  c.adv(500);   // birinchisi (1100ms oldin) oynadan chiqdi
  assert.equal(p.gate('A:kompas').ok, true, 'eski so\'rov tushgach joy ochildi');
});
