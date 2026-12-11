'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { createTelegramBot } = require('../server/telegram/bot');
const { createWatchdog } = require('../server/telegram/watchdog');
const anex = require('../server/live/anex');
const { createLive, OPERATORS } = require('../server/live');

const quiet = { warn() {}, error() {}, log() {} };
const tempDb = () => require('../server/db').open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tez-bf-')), 'test.db'));
const accounts = { agency: () => null, isActive: () => true, markupOf: () => 10, setTelegramLinker() {}, ownerChats: () => [{ id: '1' }] };

function fakeApi() {
  const sent = [];
  return {
    sent,
    texts: () => sent.map(s => s.params.text || s.params.caption || '').join('\n---\n'),
    async call(method, params) { sent.push({ method, params }); return { message_id: sent.length, photo: [{ file_id: 'F' }] }; },
    async upload(method, params) { sent.push({ method, params }); return { message_id: sent.length, photo: [{ file_id: 'F' }] }; },
    abortPoll() {}
  };
}
const iso = (days, base = Date.now()) => new Date(base + days * 86400000).toISOString().slice(0, 10);
const offer = (date, extra) => Object.assign({ opId: 'kompas', hotel: 'Rixos Premium', stars: 5, city: 'Antalya', checkIn: date, nights: 7, room: 'Standard',
  meal: 'AI', mealRaw: 'AI', price: 1000, avail: 'ok' }, extra);

function liveStub(state) {
  return {
    calls: [],
    async search(kind, params) {
      this.calls.push(params);
      return { operators: [{ id: 'kompas', status: state.status || 'ok', stale: state.stale, more: state.more }], offers: state.offers(params) };
    }
  };
}
const msg = (text) => ({ message: { chat: { id: 42, type: 'private' }, from: { id: 7, language_code: 'uz' }, text } });
const cbq = (data) => ({ callback_query: { id: 'cb', data, from: { id: 7 }, message: { chat: { id: 42, type: 'private' } } } });

test('erkin so\'rov: matndagi shartlar bilan qidiriladi va filtrlanadi, uchish shahri sozlamasi o\'zgarmaydi', async () => {
  const db = tempDb(), api = fakeApi();
  const date = iso(20);
  const live = liveStub({ offers: () => [offer(date), offer(date, { hotel: 'Cheap Inn', stars: 3, price: 500 }), offer(date, { hotel: 'Too Dear', price: 5000 })] });
  const bot = createTelegramBot({ token: 'x', db, accounts, live, root: ROOT, apiImpl: api, log: quiet, open: true });
  await bot.handle(msg('Samarqanddan Antalya ' + date + ' 7 kecha 3 kishi 5* AI $1500 gacha'));
  assert.deepStrictEqual(live.calls[0], { country: 'tr', date, nights: '7', adults: '3', from: 'skd', window: '0' });
  const buttons = JSON.stringify(api.sent.map(s => s.params.reply_markup));
  assert.match(buttons, /Rixos Premium/);
  assert.doesNotMatch(buttons, /Cheap Inn|Too Dear/);
  assert.match(api.texts(), /Tushundim/);
  assert.strictEqual(db.raw.prepare('SELECT from_city FROM tg_chats').get().from_city, 'tas');
  await bot.handle(msg('salom'));
  assert.match(api.sent[api.sent.length - 1].params.text, /oddiy matn bilan/);
  db.close();
});

test('kunlik post: kuniga bir marta suhbatga keladi, kanalga o\'zi joylanmaydi', async () => {
  const db = tempDb(), api = fakeApi();
  let t = Date.parse('2026-12-11T06:00:00Z');                       // Toshkentda 11:00
  const live = liveStub({ offers: (p) => [offer(p.date)] });
  const bot = createTelegramBot({ token: 'x', db, accounts, live, root: ROOT, apiImpl: api, log: quiet, open: true, now: () => t });
  await bot.handle(msg('/start'));
  await bot.handle(cbq('daily:tr'));
  api.sent.length = 0;
  assert.strictEqual(await bot.dailyTick(), 1);
  assert.match(api.texts(), /Rixos Premium/);
  assert.ok(api.sent.every(s => String(s.params.chat_id) === '42'));
  assert.strictEqual(await bot.dailyTick(), 0);
  t += 86400000;
  assert.strictEqual(await bot.dailyTick(), 1);
  await bot.handle(cbq('daily:off'));
  t += 86400000;
  assert.strictEqual(await bot.dailyTick(), 0);
  db.close();
});

test('narx kuzatuvi: faqat yangi javobda o\'zgarish bo\'lsa xabar beradi', async () => {
  const db = tempDb(), api = fakeApi();
  let t = Date.parse('2026-12-11T06:00:00Z'), price = 1000;
  const date = iso(20, t);
  const state = { offers: () => (price ? [offer(date, { price })] : []) };
  const bot = createTelegramBot({ token: 'x', db, accounts, live: liveStub(state), root: ROOT, apiImpl: api, log: quiet, open: true, now: () => t });
  await bot.handle(msg('Antalya ' + date + ' 7 kecha'));
  const ver = JSON.parse(db.raw.prepare('SELECT state FROM tg_chats').get().state).ver;
  await bot.handle(cbq('o:' + ver + ':0'));
  await bot.handle(cbq('watch'));
  const tick = async () => { t += 3 * 3600000 + 1000; if (new Date(t + 5 * 3600000).getUTCHours() >= 20) t += 12 * 3600000; api.sent.length = 0; await bot.watchTick(); return api.texts(); };
  assert.strictEqual(await tick(), '');
  price = 900; state.stale = true;
  assert.strictEqual(await tick(), '', 'eski natija bo\'yicha xabar yo\'q');
  state.stale = false;
  assert.match(await tick(), /Narx tushdi[\s\S]*\$1100 → <b>\$990/);
  price = 0; state.more = true;
  assert.strictEqual(await tick(), '', 'yana sahifalar bor — "yo\'q" deyilmaydi');
  state.more = false;
  assert.match(await tick(), /ko'rinmayapti/);
  assert.strictEqual(db.raw.prepare('SELECT COUNT(*) AS n FROM tg_watches').get().n, 0);
  db.close();
});

test('nazoratchi: muammo va tiklanish bir martadan yuboriladi', async () => {
  const sent = [];
  let paused = Date.now() + 60000;
  let log = [];
  const fail = { scope: 'pub', operators: [{ id: 'malva', status: 'error', error: 'timeout', source: 'operator' }] };
  const dog = createWatchdog({
    live: { allOperators: () => [{ id: 'kompas', name: 'Kompas' }, { id: 'malva', name: 'Malva' }],
      budgetStats: () => ({ operators: [{ id: 'kompas', pausedUntil: paused }] }), searchLog: () => log },
    accounts, send: async (id, text) => sent.push(text), log: quiet
  });
  log = [fail, fail, fail];
  const first = await dog.check();
  assert.match(first, /Kompas.*CAPTCHA/);
  assert.match(first, /Malva.*ketma-ket 3/);
  assert.strictEqual(await dog.check(), null);
  paused = null;
  log = [{ scope: 'pub', operators: [{ id: 'malva', status: 'ok', source: 'operator' }] }, fail, fail];
  const back = await dog.check();
  assert.match(back, /Kompas.*tugadi/);
  assert.match(back, /Malva.*yana javob/);
  assert.strictEqual(sent.length, 2);
});

test('ANEX: sukut bo\'yicha o\'chiq; yevro narxi dollar summasi bilan, valyutasi noma\'lum bo\'lsa narxsiz', async () => {
  const off = createLive({ sendJson() {}, env: {}, refreshMs: 0 });
  const on = createLive({ sendJson() {}, env: { LIVE_ANEX: '1' }, refreshMs: 0 });
  assert.ok(!off.allOperators().some(o => o.id === 'anex'));
  assert.ok(on.allOperators().some(o => o.id === 'anex'));
  off.stop(); on.stop();
  assert.ok(OPERATORS.some(o => o.id === 'anex' && o.optIn === 'LIVE_ANEX'));

  const row = (extra) => Object.assign({ hotelName: 'Raimond Hotel.', starName: '3 ***', mealName: 'BB', roomName: 'Std', checkIn: '2026-12-19T00:00:00',
    nights: 7, hNights: 7, price: 1004, additional_price: 1092.2516, currencyInc: 3, pages: 2, tourName: 'Tashkent Istanbul (regular)' }, extra);
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    const body = url.includes('TownFroms') ? [{ id: 81, nameAlt: 'Tashkent', stateFromNameAlt: 'Uzbekistan' }]
      : url.includes('States') ? [{ id: 3, stateISO: 'TR' }] : [{ prices: [row(), row({ currencyInc: 9 })] }];
    return { status: 200, text: async () => JSON.stringify(body) };
  };
  const q = { country: 'tr', date: '2026-12-19', nights: 7, adults: 2, childAges: [], from: 'tas', window: 0 };
  const now = Date.parse('2026-12-11T00:00:00Z');
  const r = await anex.search({ id: 'anex' }, q, { fetchImpl, now });
  assert.deepStrictEqual([r.offers[0].price, r.offers[0].opPrice, r.offers[0].opCurrency, r.offers[0].stars, r.offers[0].hotel], [1092.25, 1004, 'EUR', 3, 'Raimond Hotel']);
  assert.strictEqual(r.offers[1].price, null);
  assert.deepStrictEqual([r.more, r.next], [true, 2]);
  assert.match(urls[2], /STATE=3&CHECKIN_BEG=20261219&CHECKIN_END=20261219/);
  assert.strictEqual((await anex.search({ id: 'anex' }, Object.assign({}, q, { country: 'vn' }), { fetchImpl, now })).note, 'no_country');
  assert.strictEqual((await anex.search({ id: 'anex' }, Object.assign({}, q, { childAges: [5] }), { fetchImpl, now })).note, 'no_page');
});
