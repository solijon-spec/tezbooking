'use strict';

// Tariflar dollarda (migratsiya 6): eski so'm narxlar dollarga o'giriladi, yangi to'lovlar 'USD', eskilari 'UZS' bo'lib qoladi
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createAccounts } = require('../server/accounts');

test('tariffs are in dollars; old so\'m payments keep their currency, new ones are USD', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-usd-'));
  const file = path.join(dir, 'test.db');

  // Migratsiya 5 gacha bo'lgan baza: so'mdagi tariflar va bitta so'mdagi to'lov
  let db = require('../server/db').open(file);
  const accounts0 = createAccounts({ db, sendJson: () => {}, readBody: async () => '' });
  const a = accounts0.createAgency({ name: 'Sayyoh', login: 'sayyoh' }, 'admin').agency;
  db.raw.close();
  // Bazani migratsiya 6 dan oldingi holatga qaytarish: valyuta ustuni yo'q, tariflar so'mda
  const raw = new DatabaseSync(file);
  raw.exec("UPDATE meta SET v = '5' WHERE k = 'schema'");
  ['currency', 'receipt', 'receipt_at', 'amount_uzs', 'reject_reason', 'decided_by'].forEach(col => raw.exec('ALTER TABLE payments DROP COLUMN ' + col));
  raw.exec('DROP TABLE voice_leads');            // keyingi migratsiyalarda yaratiladi
  raw.exec("UPDATE tariffs SET price = CASE id WHEN 'm3' THEN 450000 WHEN 'm6' THEN 800000 ELSE 1400000 END");
  raw.prepare("INSERT INTO payments (id, agency_id, tariff_id, months, amount, status, provider, created_at, paid_at) VALUES ('old1', ?, 'm3', 3, 450000, 'paid', 'manual', 1, 1)").run(a.id);
  raw.close();

  db = require('../server/db').open(file);
  t.after(() => { try { db.raw.close(); } catch (e) { /* yopilgan */ } fs.rmSync(dir, { recursive: true, force: true }); });
  const accounts = createAccounts({ db, sendJson: () => {}, readBody: async () => '' });
  const prices = Object.fromEntries(accounts.tariffs(false).map(x => [x.id, x.price]));
  assert.deepStrictEqual(prices, { m3: 38, m6: 67, m12: 117 }, 'so\'m prices converted to whole dollars');

  const pid = accounts.createPayment(a.id, 'm3', 'manual', 'admin');
  accounts.confirmPayment(pid);
  const pays = accounts.listPayments();
  assert.strictEqual(pays.find(p => p.id === pid).currency, 'USD');
  assert.strictEqual(pays.find(p => p.id === pid).amount, prices.m3);
  assert.strictEqual(pays.find(p => p.id === 'old1').currency, 'UZS', 'old so\'m payment keeps its currency');
  const ag = accounts.listAgencies().find(x => x.id === a.id);
  assert.deepStrictEqual({ usd: ag.paidTotal, uzs: ag.paidTotalUzs }, { usd: prices.m3, uzs: 450000 });
});
