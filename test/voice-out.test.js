'use strict';

// Agent ovozini chiqarish (js/voice-out.js): Google bo'laklari kech va notekis kelganda ovoz uzilib-uzilib ketmasin.
// AudioWorklet muhiti soxta: process() 128 namunadan, 24 kHz soat bo'yicha chaqiriladi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RATE = 24000, BLOCK = 128;
function voiceOut() {
  let Cls;
  const posted = [];
  class AudioWorkletProcessor { constructor() { this.port = { postMessage: (m) => posted.push(m) }; } }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/voice-out.js'), 'utf8'), { AudioWorkletProcessor, sampleRate: RATE, Math, registerProcessor: (n, C) => { Cls = C; } });
  return { node: new Cls(), posted };
}
// Uzluksiz 200 Hz ovoz, ms uzunlikdagi bo'laklarda
const speech = (ms, count) => { let n = 0; return Array.from({ length: count }, () => Int16Array.from({ length: RATE * ms / 1000 }, () => Math.round(12000 * Math.sin(2 * Math.PI * 200 * n++ / RATE)))); };
// events: [vaqt ms, xabar]; chiqqan ovozni qaytaradi
function run(node, events, ms) {
  const out = [], left = events.slice().sort((a, b) => a[0] - b[0]);
  for (let t = 0; t < RATE * ms / 1000; t += BLOCK) {
    while (left.length && left[0][0] <= t / RATE * 1000) node.port.onmessage({ data: left.shift()[1] });
    const block = new Float32Array(BLOCK);
    node.process([], [[block]]);
    out.push(...block);
  }
  return out;
}
const biggestJump = (out) => out.reduce((m, v, i) => Math.max(m, i ? Math.abs(v - out[i - 1]) : 0), 0);
const NATURAL = 0.366 * 2 * Math.PI * 200 / RATE * 1.3;      // shu ovozning o'zidagi eng katta qadam (+30%)
// Nechta joyda ovoz o'rtasida jimlik bor (10 ms dan uzun)
const holes = (out) => { let n = 0, zero = 0, started = false; for (const v of out) { if (v === 0) zero++; else { if (started && zero > RATE / 100) n++; started = true; zero = 0; } } return n; };

test('voice out: uneven chunks (up to 200 ms late) play as one unbroken wave, sample for sample', () => {
  const { node, posted } = voiceOut();
  const chunks = speech(100, 20);
  const late = [0, 60, 180, 20, 0, 200, 90, 10, 150, 0, 200, 30, 0, 120, 190, 0, 70, 200, 10, 0];
  let prev = 0;
  const events = chunks.map((c, i) => [prev = Math.max(prev, i * 100 + late[i]), c]);
  const out = run(node, [...events, [prev, 'end']], 3000);
  assert.equal(holes(out), 0);
  assert.ok(biggestJump(out) < NATURAL, 'bo\'laklar chokida "chiq" yo\'q');
  assert.ok(Math.abs(out.filter(v => v !== 0).length - 48000 * 0.99) < 600, 'namuna yo\'qolmagan');
  assert.deepEqual(posted, ['idle']);
});

test('voice out: a real network stall is one smooth pause, is counted, and enlarges the reserve', () => {
  const { node, posted } = voiceOut();
  const chunks = speech(100, 20);
  // 6-bo'lakdan keyin aloqa 800 ms to'xtaydi, qolgani har 130 ms da (real vaqtdan sekin) keladi
  const events = chunks.map((c, i) => [i < 6 ? i * 100 : 1400 + (i - 6) * 130, c]);
  const out = run(node, [...events, [1400 + 14 * 130, 'end']], 5000);
  assert.equal(holes(out), 1, 'har bo\'lakda emas, bir marta');
  assert.ok(biggestJump(out) < NATURAL * 1.5);
  const stats = posted.filter(m => m !== 'idle');
  assert.equal(stats.length, 1);
  assert.equal(stats[0].breaks, 1);
  assert.ok(stats[0].gap > 0.4 && stats[0].gap < 0.8, String(stats[0].gap));
  assert.equal(node.reserve, 0.5 * RATE);
  assert.equal(posted.at(-1), 'idle');
});

test('voice out: a short answer is not stuck in the reserve; the end of a turn is not a break', () => {
  const a = voiceOut();
  const [short] = speech(100, 1);
  assert.ok(run(a.node, [[0, short], [30, 'end']], 200).filter(v => v).length > 2000);
  assert.deepEqual(a.posted, ['idle']);
  const b = voiceOut();                                   // "gap tugadi" belgisi kelmasa ham aytiladi
  assert.ok(run(b.node, [[0, speech(100, 1)[0]]], 1500).filter(v => v).length > 1500);
  assert.deepEqual(b.posted.filter(m => m !== 'idle'), []);
  // navbatdagi gap oldingisining uzilishi emas
  run(a.node, [[0, short], [0, 'end']], 500);
  assert.ok(a.posted.every(m => m === 'idle'));
});

test('voice out: when the client interrupts, the old words stop at once without a click and do not come back', () => {
  const { node, posted } = voiceOut();
  const chunks = speech(100, 20);
  const next = new Int16Array(4800).fill(3000);
  const out = run(node, [...chunks.map(c => [0, c]), [500, 'clear'], [900, next], [900, 'end']], 1500);
  const at = (ms) => out.slice(RATE * ms / 1000, RATE * (ms + 50) / 1000);
  assert.ok(at(400).some(v => v) && at(520).every(v => v === 0));
  assert.ok(biggestJump(out.slice(0, RATE * 0.8)) < NATURAL * 1.5);
  assert.ok(Math.abs(Math.max(...at(1000)) - 3000 / 32768) < 1e-6);
  assert.deepEqual(posted, ['idle', 'idle']);
});
