'use strict';
// Kod o'zgargach (DATA_V) bazadagi eski avlod natijalari berilmaydi: operator qayta so'raladi (2026-12-22: deploy'dan keyin
// eski kod saqlagan "Wyndham Garden Grandworld" paketi Asialuxe'da yo'q bo'lsa ham bazadan soatlab chiqib turardi)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLive } = require('../server/live');

const MIN = 60000;
const CONFIG = { globalConcurrency: 4, operatorConcurrency: 2, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false };

function make(file, calls, clock) {
  return createLive({
    sendJson: () => {}, now: () => clock.t, env: {}, refreshMs: 0, dbFreshMs: 60 * MIN, lastGoodFile: file,
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }],
    searches: {
      tours: async (op, q) => { calls.push(q.date); return { offers: [{ opId: op.id, hotel: 'Hotel ' + calls.length, checkIn: q.date, nights: q.nights, price: 1000, avail: 'ok' }] }; },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] })
    },
    config: CONFIG
  });
}

test('bazadagi oldingi avlod (eski kod) natijasi deploy\'dan keyin berilmaydi — operator qayta so\'raladi', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tez-gen-')), 'lg.db');
  const clock = { t: Date.parse('2026-12-22T07:00:00Z') };
  const calls = [];
  const params = { country: 'vn', date: '2027-02-11', nights: '7', adults: '2', window: '0' };
  const a = make(file, calls, clock);
  await a.searchOne('tours', 'kompas', params);
  a.stop();
  // Shu fayldagi yozuv eski kod (oldingi avlod) yozgandek
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file);
  const rows = db.prepare('SELECT k, data FROM last_good').all();
  assert.ok(rows.length >= 1);
  for (const r of rows) { const d = JSON.parse(r.data); d.v = (d.v || 1) - 1; db.prepare('UPDATE last_good SET data = ? WHERE k = ?').run(JSON.stringify(d), r.k); }
  db.close();
  clock.t += 5 * MIN;                                   // bir soat ichida — joriy avlod bo'lsa bazadan berilardi
  const b = make(file, calls, clock);
  const r = await b.searchOne('tours', 'kompas', params);
  b.stop();
  assert.equal(calls.length, 2, 'eski avlod natijasi berilmadi, operator qayta so\'raldi');
  assert.equal(r.offers[0].hotel, 'Hotel 2');
  assert.ok(!r.dbAt);
});
