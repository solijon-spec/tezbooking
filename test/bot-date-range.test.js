'use strict';
// Telegram bot: "10-20 yanvar, 7 kecha" — jo'nash oralig'i (saytdagi "dan — gacha" kabi); agent topshiriqlari o'zgarmaydi (2026-12-22)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { createTelegramBot } = require('../server/telegram/bot');
const parser = require('../js/agent-parser.js');

const quiet = { warn() {}, error() {}, log() {} };
const tempDb = () => require('../server/db').open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tez-range-')), 'test.db'));
const accounts = { agency: () => null, isActive: () => true, markupOf: () => 10, setTelegramLinker() {}, ownerChats: () => [{ id: '1' }] };
const fakeApi = () => {
  const sent = [];
  return { sent, texts: () => sent.map(s => s.params.text || s.params.caption || '').join('\n---\n'),
    async call(method, params) { sent.push({ method, params }); return { message_id: sent.length }; },
    async upload(method, params) { sent.push({ method, params }); return { message_id: sent.length }; }, abortPoll() {} };
};
const iso = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const offer = (date, hotel) => ({ opId: 'kompas', hotel, stars: 5, city: 'Antalya', checkIn: date, depDate: date, nights: 7, room: 'Standard',
  meal: 'AI', mealRaw: 'AI', price: 1000, avail: 'ok' });
const msg = (text) => ({ message: { chat: { id: 42, type: 'private' }, from: { id: 7, language_code: 'uz' }, text } });

test('bot: ikki sana + tunlar — jo\'nash oralig\'i, oraliqdagi hamma kunning paketlari', async () => {
  const db = tempDb(), api = fakeApi();
  const a = iso(30), b = iso(40);
  const calls = [];
  const live = { async search(kind, params) { calls.push(params);
    return { operators: [{ id: 'kompas', status: 'ok' }], offers: [offer(a, 'First Day Hotel'), offer(iso(35), 'Middle Day Hotel'), offer(b, 'Last Day Hotel')] }; } };
  const bot = createTelegramBot({ token: 'x', db, accounts, live, root: ROOT, apiImpl: api, log: quiet, open: true });
  await bot.handle(msg('Antalya ' + a + ' dan ' + b + ' gacha 7 kecha 2 kishi'));
  assert.doesNotMatch(api.texts(), /≤ \$/, 'sana byudjet deb o\'qilmaydi');
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(calls[0], { country: 'tr', date: a, dateTo: b, nights: '7', adults: '2', from: 'tas', window: '0' });
  const buttons = JSON.stringify(api.sent.map(s => s.params.reply_markup));
  assert.match(buttons, /First Day Hotel/);
  assert.match(buttons, /Middle Day Hotel/);
  assert.match(buttons, /Last Day Hotel/);
  assert.match(api.texts(), new RegExp(a.slice(8, 10) + '\\.' + a.slice(5, 7) + '–' + b.slice(8, 10) + '\\.' + b.slice(5, 7)));
  db.close();
});

test('bot: tunlarsiz ikki sana — avvalgidek uchish va qaytish (oraliq emas)', async () => {
  const db = tempDb(), api = fakeApi();
  const a = iso(30), b = iso(37);
  const calls = [];
  const live = { async search(kind, params) { calls.push(params); return { operators: [{ id: 'kompas', status: 'ok' }], offers: [] }; } };
  const bot = createTelegramBot({ token: 'x', db, accounts, live, root: ROOT, apiImpl: api, log: quiet, open: true });
  await bot.handle(msg('Antalya ' + a + ' dan ' + b + ' gacha 2 kishi'));
  assert.ok(calls.length >= 1);
  assert.strictEqual(calls[0].dateTo, undefined);
  assert.strictEqual(calls[0].nights, '7');
  db.close();
});

test('bot: so\'zli oraliqlar — "10 dan 20 gacha", "10 yanvardan 20 yanvargacha", "с 10 по 20 января"', () => {
  for (const t of ['Antalya 10 yanvardan 20 yanvargacha 7 kecha', 'Анталья с 10 по 20 января 7 ночей', 'Antalya 10-chi yanvardan 20-chi yanvargacha']) {
    const r = parser.parseDepartureRange(t);
    assert.ok(r, t);
    assert.strictEqual(r.date.slice(5), '01-10', t);
    assert.strictEqual(r.dateTo.slice(5), '01-20', t);
  }
  const plain = parser.parseDepartureRange('Antalya 10 dan 20 gacha $1500 gacha');
  assert.strictEqual(Number(plain.dateTo.slice(8)), 20);
  assert.strictEqual(plain.nights, null, 'tunlar aytilmagan — bot 7 kechani oladi');
  assert.strictEqual(parser.parseNaturalLanguage(parser.withoutDates('Antalya 10 dan 20 gacha $1500 gacha', plain.raw)).parameters.budget, 1500);
});

test('agent tahlilchisi o\'zgarmagan: "10-20, 7 kecha" agentda hali ham uchish/qaytish (10 kecha), oraliq faqat botda', () => {
  const a = iso(30), b = iso(40);
  const p = parser.parseNaturalLanguage('Antalya ' + a + ' dan ' + b + ' gacha 7 kecha 2 kishi').parameters;
  assert.strictEqual(p.nights, 10);
  assert.strictEqual(p.dateTo, undefined);
  const r = parser.parseDepartureRange('Antalya ' + a + ' dan ' + b + ' gacha 7 kecha');
  assert.deepStrictEqual({ date: r.date, dateTo: r.dateTo, nights: r.nights }, { date: a, dateTo: b, nights: 7 });
  assert.strictEqual(parser.parseDepartureRange('Antalya ' + a + ' dan ' + b + ' gacha'), null);
  assert.strictEqual(parser.parseDepartureRange('Antalya ' + a + ' dan ' + iso(37) + ' gacha 7 kecha'), null, 'oraliq = tunlar: bu safar sanalari');
  assert.deepStrictEqual(parser.parseDepartureRange('Antalya ' + a + ' dan ' + iso(55) + ' gacha 7 kecha').dateTo, iso(43), 'ko\'pi bilan 14 kun');
});
