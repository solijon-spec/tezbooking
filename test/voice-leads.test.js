'use strict';

// Arizalar va AI qo'ng'iroq: Telegram xabari -> ariza -> qo'ng'iroq (server/voice/index.js, phone.js, telegram/bot.js).
// Asterisk, Gemini va Telegram — soxta, tashqariga so'rov ketmaydi. Haqiqiy Asterisk bilan sinash: deploy/phone/README.md
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { createAccounts } = require('../server/accounts');
const { createVoiceApi, isTourAsk, findPhone } = require('../server/voice');
const { createTelegramBot } = require('../server/telegram/bot');
const { toBase64 } = require('../js/voice-live.js');

const DAY = Date.parse('2026-12-26T07:00:00Z');      // Toshkentda 12:00
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 4000) { for (let t = 0; t < ms; t += 20) { if (await fn()) return; await sleep(20); } assert.fail('kutilgan holat kelmadi: ' + fn); }
let nextPort = 19092;

// Gemini o'rniga: model nima qilishini test o'zi yuboradi
class FakeGemini {
  constructor(url) { this.url = url; this.readyState = 1; this.got = []; FakeGemini.last = this; setTimeout(() => this.onopen(), 0); }
  send(s) { const m = JSON.parse(s); this.got.push(m); if (m.setup) this.model({ setupComplete: {} }); }
  model(m) { setTimeout(() => this.onmessage({ data: JSON.stringify(m) }), 0); }
  speak(samples) { this.model({ serverContent: { modelTurn: { parts: [{ inlineData: { data: toBase64(new Int16Array(samples).fill(1000)) } }] } } }); }
  tool(name, args) { this.model({ toolCall: { functionCalls: [{ id: name, name, args }] } }); }
  close(code = 1000) { if (this.readyState === 3) return; this.readyState = 3; setTimeout(() => this.onclose({ code }), 0); }
}

function setup(t, env = {}, clock = () => DAY) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-leads-'));
  const db = require('../server/db').open(path.join(dir, 'v.db'));
  const sendJson = (res, status, body) => { res.status = status; res.body = body; };
  const readBody = (req) => Promise.resolve(req.body || '');
  const real = createAccounts({ db, sendJson, readBody });
  const make = (login, active = true) => {
    const a = real.createAgency({ name: login + ' Travel', login, password: 'Parol-12345', markup: 10 }, 'admin').agency;
    if (active) db.raw.prepare('UPDATE agencies SET paid_until = ? WHERE id = ?').run(Date.now() + 86400000, a.id);
    return a;
  };
  const agencies = { bahrom: make('bahrom'), boshqa: make('boshqa'), tarifsiz: make('tarifsiz', false) };
  const accounts = Object.assign({}, real, { agencyOf: (req) => (agencies[req.headers.cookie] ? db.raw.prepare('SELECT * FROM agencies WHERE login = ?').get(req.headers.cookie) : null) });
  const port = nextPort++, ari = [], channels = new Set();
  const offer = { opId: 'kompas', hotel: 'Blue Beach', stars: 4, city: 'Antalya', price: 1000, nights: 7, depDate: '2027-01-17', checkIn: '2027-01-17', dep: 245, meal: 'AI', room: 'STD', avail: 'ok' };
  const api = createVoiceApi({ db, accounts, sendJson, readBody, rate: () => 12000, now: clock, adminAuthed: () => false, agencyContext: (id) => ({ id }), WebSocketImpl: FakeGemini, log: { error() {} },
    live: { checkQuery() {}, searchWithin: async () => ({ offers: [offer], operators: [{ id: 'kompas', status: 'ok', count: 1 }] }) },
    env: Object.assign({ GEMINI_API_KEY: 'k', PHONE_ARI_PASSWORD: 'ari-parol', PHONE_SOCKET_PORT: String(port) }, env),
    fetchImpl: async (url, init) => {
      if (url.includes('googleapis')) return { ok: true, status: 200, json: async () => ({ name: 'auth_tokens/x' }) };
      const id = url.split('/').pop();
      ari.push({ method: init.method, id, body: init.body && JSON.parse(init.body), auth: init.headers.authorization });
      if (init.method === 'POST') channels.add(id);
      if (init.method === 'DELETE') channels.delete(id);
      return { ok: channels.has(id), status: channels.has(id) ? 200 : 404 };
    } });
  t.after(() => { api.phone.close(); db.raw.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  async function call(who, method, route, body) {
    const res = {}, url = '/api/agency/voice/' + route;
    await api.handle({ method, headers: { cookie: who, 'content-type': 'application/json' }, body: body === undefined ? '' : JSON.stringify(body) }, res, url, new URL('http://x' + url));
    return res;
  }
  const leads = async (who = 'bahrom') => (await call(who, 'GET', 'leads')).body.leads;
  const chat = (text, o) => api.fromChat(Object.assign({ agencyId: agencies.bahrom.id, source: 'telegram', chatRef: 'tg:1', name: 'Dilnoza', contact: '@d', text }, o));
  // Mijoz go'shakni ko'tardi: Asterisk AudioSocket bilan ulanadi
  async function answer(id) {
    const s = net.connect(port, '127.0.0.1'), frames = [];
    let buf = Buffer.alloc(0);
    s.on('data', d => { buf = Buffer.concat([buf, d]); while (buf.length >= 3 && buf.length >= 3 + buf.readUInt16BE(1)) { const n = 3 + buf.readUInt16BE(1); frames.push(buf.subarray(0, n)); buf = buf.subarray(n); } });
    s.on('error', () => {});
    const out = { s, frames, closed: false, audio: () => frames.filter(f => f[0] === 0x10) };
    s.on('close', () => { out.closed = true; });
    await new Promise(r => s.on('connect', r));
    s.write(Buffer.concat([Buffer.from([1, 0, 16]), Buffer.from(id.replace(/-/g, ''), 'hex')]));
    return out;
  }
  return { db, api, accounts, agencies, call, leads, chat, ari, channels, answer };
}

test('leads: only tour requests are recognised, and phone numbers are found in any usual spelling', () => {
  for (const s of ['Turkiyaga 17 yanvarga 2 kishi', 'Dubayga tur narxi qancha', 'Сколько стоит тур в Египет?', 'mehmonxona kerak edi']) assert.ok(isTourAsk(s), s);
  for (const s of ['Salom', 'ertaga soat 5 da uchrashamiz', 'Onam Turkiyadan keldi', 'Тургунов звонил', '']) assert.ok(!isTourAsk(s), s);
  for (const s of ['+998 90 123-45-67', 'raqamim 901234567', '(90) 123 45 67 tel qiling']) assert.equal(findPhone(s), '+998901234567', s);
  for (const s of ['17.01.2027 1500', '8600123412341234', '2 kishi']) assert.equal(findPhone(s), '', s);
});

test('leads: a private message is not stored; a tour request becomes one lead and later messages complete it', async t => {
  const { chat, leads } = setup(t);
  assert.equal(chat('Salom, qalaysiz'), null);
  assert.deepEqual(await leads(), []);
  assert.equal(chat('Turkiyaga 17 yanvarga 2 kishi').askPhone, true);
  assert.equal(chat('90 123 45 67').askPhone, false);
  assert.equal(chat('rahmat').askPhone, false, 'raqam faqat bir marta so\'raladi');
  const [l, ...rest] = await leads();
  assert.equal(rest.length, 0);
  assert.deepEqual([l.phone, l.text, l.status, l.name], ['+998901234567', 'Turkiyaga 17 yanvarga 2 kishi\n90 123 45 67\nrahmat', 'new', 'Dilnoza']);
  assert.equal(chat('Dubayga paket bormi +998 93 111 22 33', { chatRef: 'tg:2' }).askPhone, false);
  assert.equal((await leads()).length, 2);
});

test('leads: an agency sees, changes and calls only its own; a plan is required', async t => {
  const { chat, call, leads, ari } = setup(t);
  const { id } = chat('Turkiyaga tur narxi +998901234567');
  assert.deepEqual(await leads('boshqa'), []);
  assert.equal((await call('', 'GET', 'leads')).status, 401);
  assert.equal((await call('tarifsiz', 'GET', 'leads')).status, 402);
  assert.equal((await call('boshqa', 'POST', 'lead', { id, phone: '901112233' })).status, 404);
  assert.equal((await call('boshqa', 'POST', 'dial', { id, consent: true })).status, 404);
  assert.equal((await call('bahrom', 'POST', 'lead', { id, phone: '12' })).body.error, 'bad_phone');
  assert.equal((await call('bahrom', 'POST', 'lead', { id, phone: '93 111 22 33' })).status, 200);
  assert.equal((await leads())[0].phone, '+998931112233');
  assert.equal((await call('bahrom', 'POST', 'lead', { source: 'instagram', text: 'Dubay', name: 'Ali', agencyId: 'x' })).status, 201);
  assert.deepEqual((await leads()).map(l => l.source).sort(), ['instagram', 'telegram']);
  assert.equal(ari.length, 0);
});

test('phone: test mode rings only the test phone; consent, number, line and working hours are checked', async t => {
  const { chat, call, ari, channels, leads } = setup(t);
  const { id } = chat('Turkiyaga tur narxi +998901234567'), noPhone = chat('Dubayga paket', { chatRef: 'tg:2' }).id;
  assert.equal((await call('bahrom', 'POST', 'dial', { id })).body.error, 'consent_required');
  assert.equal((await call('bahrom', 'POST', 'dial', { id: noPhone, consent: true })).body.error, 'bad_phone');
  assert.equal(ari.length, 0);
  assert.equal((await call('bahrom', 'POST', 'dial', { id, consent: true })).status, 200);
  assert.equal(ari[0].body.endpoint, 'PJSIP/1001', 'sinovda mijoz raqami terilmaydi');
  assert.equal(ari[0].auth, 'Basic ' + Buffer.from('tezbooking:ari-parol').toString('base64'));
  assert.equal((await leads()).find(l => l.id === id).callState, 'ringing');
  assert.equal((await call('bahrom', 'POST', 'dial', { id, consent: true })).body.error, 'line_busy');
  channels.clear();                                                            // mijoz ko'tarmadi
  await until(async () => (await leads()).find(l => l.id === id).callState === 'no_answer');
  assert.equal(FakeGemini.last.readyState, 3, 'Gemini ulanishi ochiq qolmaydi');

  const real = setup(t, { PHONE_TRUNK: 'operator' });
  const r = real.chat('Turkiyaga tur narxi +998901234567');
  assert.equal((await real.call('bahrom', 'POST', 'dial', { id: r.id, consent: true })).status, 200);
  assert.equal(real.ari[0].body.endpoint, 'PJSIP/998901234567@operator');
  const evening = setup(t, { PHONE_TRUNK: 'operator' }, () => Date.parse('2026-12-26T13:00:00Z'));   // 18:00
  const e = evening.chat('Turkiyaga tur narxi +998901234567');
  assert.equal((await evening.call('bahrom', 'POST', 'dial', { id: e.id, consent: true })).body.error, 'closed_hours');
  const off = setup(t, { PHONE_ARI_PASSWORD: '' });
  assert.equal((await off.call('bahrom', 'POST', 'dial', { id: off.chat('Turkiyaga tur +998901234567').id, consent: true })).body.error, 'phone_off');
});

test('phone: sound flows both ways in real time, an interruption stops the speech, the result lands in the lead', async t => {
  const { chat, call, ari, leads, answer } = setup(t);
  const { id } = chat('Turkiyaga 17 yanvarga 2 kishi +998901234567');
  await call('bahrom', 'POST', 'dial', { id, consent: true });
  const stranger = await answer('00000000-0000-4000-8000-000000000000');
  await until(() => stranger.closed);
  const g = FakeGemini.last, tel = await answer(ari[0].id);
  await until(async () => (await leads())[0].callState === 'talking');
  assert.match(g.got[0].setup.systemInstruction.parts[0].text, /a minute or two now[\s\S]*Turkiyaga 17 yanvarga 2 kishi/);
  tel.s.write(Buffer.concat([Buffer.from([0x10, 1, 64]), Buffer.alloc(320, 1), Buffer.from([0x10, 1, 64]), Buffer.alloc(320, 1)]));
  await until(() => g.got.some(m => m.realtimeInput && m.realtimeInput.audio));
  assert.equal(g.got.find(m => m.realtimeInput && m.realtimeInput.audio).realtimeInput.audio.mimeType, 'audio/pcm;rate=8000');

  g.speak(24000 * 5 + 1);                                                      // 5 soniyalik gap
  await sleep(500);
  const early = tel.audio().length;
  assert.ok(early > 10 && early < 60, 'hammasi birdan yuborilmaydi: ' + early);
  assert.equal(tel.audio()[1].length, 323);
  assert.ok(Math.abs(tel.audio()[1].readInt16LE(3) - 1000) < 3);
  g.model({ serverContent: { interrupted: true } });
  await sleep(100);
  const stopped = tel.audio().length;
  await sleep(300);
  assert.equal(tel.audio().length, stopped, 'mijoz gapirsa AI jim bo\'ladi');

  g.tool('search_packages', { country: 'tr', date: '2027-01-17', nights: 7, adults: 2 });
  await until(() => g.got.some(m => m.toolResponse));
  const [p] = g.got.find(m => m.toolResponse).toolResponse.functionResponses[0].response.packages;
  assert.equal(p.price_total_usd, 1100, 'mijozga faqat mijoz narxi');
  g.tool('save_lead', { summary: 'Blue Beach yoqdi', next_step: 'manager_call', name: 'Dilnoza opa', package_ids: [p.id] });
  g.tool('end_call', {});
  await until(() => tel.closed);
  assert.ok(tel.frames.some(f => f[0] === 0x00), 'go\'shak qo\'yildi');
  const [l] = await leads();
  assert.deepEqual([l.callState, l.status, l.name, l.offers[0].hotel, l.offers[0].liked], ['done', 'manager_call', 'Dilnoza opa', 'Blue Beach', true]);
});

test('telegram: a connected business account feeds the leads; own replies, bots and strangers do not', async t => {
  const { db, api, accounts, agencies, leads } = setup(t);
  const sent = [], conn = (over) => Object.assign({ id: 'BC', user: { id: 77 }, user_chat_id: 77, rights: { can_reply: true }, is_enabled: true }, over);
  let current = conn();
  const make = () => createTelegramBot({ token: 'x', db, accounts, live: null, root: path.resolve(__dirname, '..'), log: { log() {}, warn() {}, error() {} }, onChat: api.fromChat,
    apiImpl: { call: async (m, p) => { sent.push([m, p]); return m === 'getBusinessConnection' ? current : true; }, upload: async () => true, abortPoll() {} } });
  const write = (bot, text, from = { id: 5, first_name: 'Ali', username: 'ali' }, chat = from.id) => bot.handle({ business_message: { business_connection_id: 'BC', chat: { id: chat, type: 'private' }, from, text } });
  const asks = () => sent.filter(([m, p]) => m === 'sendMessage' && p.business_connection_id === 'BC');
  let bot = make();
  await bot.handle({ business_connection: conn() });
  await write(bot, 'Turkiyaga tur narxi qancha');
  assert.equal((await leads()).length, 0, 'firmaga ulanmagan akkaunt');
  db.raw.prepare('UPDATE tg_chats SET agency_id = ? WHERE chat_id = ?').run(agencies.bahrom.id, '77');

  bot = make();                                                                // server qayta ishga tushdi: ulanish Telegram'dan so'raladi
  await write(bot, 'Salom');
  await write(bot, 'Turkiyaga tur narxi qancha', { id: 77 }, 5);
  await write(bot, 'Turkiyaga tur narxi qancha', { id: 6, is_bot: true });
  assert.equal((await leads()).length, 0);
  await write(bot, 'Turkiyaga tur narxi qancha');
  assert.equal(asks().length, 1);
  assert.match(asks()[0][1].text, /Telefon raqamingizni/);
  await write(bot, '90 123 45 67');
  assert.equal(asks().length, 1);
  assert.deepEqual((await leads()).map(l => [l.name, l.contact, l.phone]), [['Ali', '@ali', '+998901234567']]);

  current = conn({ rights: {} }); bot = make();
  await write(bot, 'Сколько стоит тур в Египет', { id: 8, first_name: 'Olga' });
  assert.equal((await leads()).length, 2);
  assert.equal(asks().length, 1, 'ruxsatsiz mijozga yozilmaydi');
  await bot.handle({ business_connection: conn({ is_enabled: false }) });
  await write(bot, 'Dubayga tur narxi', { id: 9 });
  assert.equal((await leads()).length, 2, 'uzilgan akkaunt');
});
