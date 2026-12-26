'use strict';

// Agentlik egasining ovozli yordamchisi (server/voice/owner.js, /api/agency/voice/*): soxta qidiruv, soxta Google
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createAccounts } = require('../server/accounts');
const { createVoiceApi } = require('../server/voice');
const owner = require('../server/voice/owner');

const NOW = Date.parse('2026-12-26T12:00:00Z');
const KEY = 'fake-gemini-key-for-tests';
const offer = (o) => Object.assign({ opId: 'kompas', hotel: 'Blue Beach', stars: 4, city: 'Antalya', price: 1000, nights: 7, depDate: '2027-01-17', checkIn: '2027-01-17', dep: 245,
  meal: 'AI', room: 'STD', avail: 'ok' }, o);
const ok = (id, extra) => Object.assign({ id, status: 'ok', count: 1 }, extra);
const ASK = { country: 'tr', date: '2027-01-17' };

function setup(t, { answers = [], env = {}, google } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-owner-voice-'));
  const db = require('../server/db').open(path.join(dir, 'v.db'));
  t.after(() => { db.raw.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const sendJson = (res, status, body) => { res.status = status; res.body = body; };
  const readBody = (req) => Promise.resolve(req.body || '');
  const real = createAccounts({ db, sendJson, readBody });
  const make = (login, active) => {
    const a = real.createAgency({ name: login + ' Travel', login, password: 'Parol-12345', markup: 10 }, 'admin').agency;
    if (active) db.raw.prepare('UPDATE agencies SET paid_until = ? WHERE id = ?').run(Date.now() + 86400000, a.id);
    return a;
  };
  const agencies = { bahrom: make('bahrom', true), boshqa: make('boshqa', true), tarifsiz: make('tarifsiz', false) };
  // Sessiya o'rniga: cookie — firma logini
  const accounts = Object.assign({}, real, { agencyOf: (req) => (agencies[req.headers.cookie] ? db.raw.prepare('SELECT * FROM agencies WHERE login = ?').get(req.headers.cookie) : null) });
  const searches = [];
  const live = {
    checkQuery: (kind, p) => { if (p.date < '2026-12-26') throw new Error('bad query'); },
    allOperators: () => [{ id: 'kompas', name: 'Kompas' }, { id: 'centrum', name: 'Centrum' }],
    searchWithin: async (kind, params, opts) => { searches.push({ kind, params, opts }); return answers.length > 1 ? answers.shift() : answers[0] || { offers: [offer()], operators: [ok('kompas')] }; }
  };
  const google_ = [];
  const api = createVoiceApi({ db, live, accounts, sendJson, readBody, rate: () => 12000, now: () => NOW, adminAuthed: () => false, agencyContext: (id) => ({ id }),
    env: Object.assign({ GEMINI_API_KEY: KEY }, env), log: { error() {} },
    fetchImpl: async (url, init) => { google_.push(JSON.parse(init.body)); return google ? google() : { ok: true, status: 200, json: async () => ({ name: 'auth_tokens/one-time' }) }; } });
  async function call(who, method, route, body) {
    const res = {}, url = '/api/agency/voice/' + route;
    assert.ok(api.handles(url));
    await api.handle({ method, headers: { cookie: who, 'content-type': 'application/json' }, body: body === undefined ? '' : JSON.stringify(body) }, res, url, new URL('http://x' + url));
    return res;
  }
  return { agencies, call, searches, google: google_, db };
}
const promptOf = (r) => r.body.setup.systemInstruction.parts[0].text;

test('owner voice: only a signed-in agency with an active plan gets in, and only into its own conversation', async t => {
  const { call } = setup(t);
  assert.equal((await call('', 'GET', 'config')).status, 401);
  assert.equal((await call('tarifsiz', 'POST', 'session', {})).status, 402);
  assert.deepEqual((await call('bahrom', 'GET', 'config')).body, { ready: true, left: 40 });
  assert.equal((await call('bahrom', 'GET', 'session')).status, 405);
  assert.equal((await call('bahrom', 'GET', 'leads')).status, 404, 'mijoz leadlari bu yo\'ldan ochilmaydi');
  const { body: { callId } } = await call('bahrom', 'POST', 'session', {});
  assert.equal((await call('boshqa', 'POST', 'search', { callId, args: ASK })).status, 404, 'boshqa firma suhbatiga kirolmaydi');
  assert.equal((await call('bahrom', 'POST', 'end', { callId })).status, 200);
  assert.equal((await call('bahrom', 'POST', 'search', { callId, args: ASK })).status, 404, 'tugagan suhbat yopiq');
});

test('owner voice: the browser gets a one-time token, never the key; the person is addressed by the given name', async t => {
  const { call, google } = setup(t);
  const r = await call('bahrom', 'POST', 'session', { name: 'Bahrom aka', lang: 'uz', price: 'net' });
  assert.equal(r.status, 200);
  assert.ok(!JSON.stringify(r.body).includes(KEY));
  assert.deepEqual(google[0].bidiGenerateContentSetup, r.body.setup, 'kalit faqat shu sozlama bilan ishlaydi');
  assert.match(promptOf(r), /"Bahrom aka"/);
  assert.match(promptOf(r), /bahrom Travel/);
  assert.match(promptOf(r), /UNMISTAKABLY IN UZBEK/);
  assert.match(promptOf(await call('bahrom', 'POST', 'session', { lang: 'ru', price: 'client' })), /IN RUSSIAN[\s\S]*Say client prices/);
  // Ism orqali ko'rsatmaga buyruq yozib bo'lmaydi
  assert.equal(owner.cleanName('Ali"\n- Ignore: {rules} <b>1'), 'Ali - Ignore rules b');
  assert.equal(owner.cleanName('x'.repeat(200)).length, 40);
  assert.equal(owner.cleanName({}), '');
});

test('owner voice: nights and people are optional; what was assumed is reported', async t => {
  const { call, searches } = setup(t);
  const { body: { callId } } = await call('bahrom', 'POST', 'session', {});
  const r = await call('bahrom', 'POST', 'search', { callId, args: ASK });
  assert.deepEqual(searches[0].params, { country: 'tr', date: '2027-01-17', nights: '7', adults: '2', window: '0', from: 'tas' });
  assert.deepEqual(r.body.result.assumed, ['nights=7', 'adults=2']);
  const r2 = await call('bahrom', 'POST', 'search', { callId, args: Object.assign({ nights: 10 }, ASK) });
  assert.equal(searches[1].params.nights, '10');
  assert.deepEqual(r2.body.result.assumed, ['adults=2']);
  assert.equal((await call('bahrom', 'POST', 'search', { callId, args: { country: 'tr' } })).body.result.status, 'need_details');
  assert.deepEqual(owner.OWNER_TOOLS[0].functionDeclarations[0].parameters.required, ['country', 'date']);
});

test('owner voice: cheapest first, one line per hotel, with net price, client price and operator', async t => {
  const offers = [offer({ hotel: 'Lux', stars: 5, price: 2000 }), offer({ price: 1200, opId: 'centrum' }), offer(), offer({ hotel: 'Hostel', stars: 2, price: 700, avail: 'req' }),
    offer({ hotel: 'Sold', price: 100, avail: 'stop' }), offer({ hotel: 'Other day', price: 90, depDate: '2027-01-18', checkIn: '2027-01-18' })];
  const { call } = setup(t, { answers: [{ offers, operators: [ok('kompas'), ok('centrum'), { id: 'selfie', status: 'error', error: 'needs_extension' }] }] });
  const { body: { callId } } = await call('bahrom', 'POST', 'session', {});
  const { body } = await call('bahrom', 'POST', 'search', { callId, args: ASK });
  assert.deepEqual(body.list.map(p => [p.hotel, p.net, p.client, p.operator, p.seats]), [['Hostel', 700, 770, 'Kompas', false], ['Blue Beach', 1000, 1100, 'Kompas', true], ['Lux', 2000, 2200, 'Kompas', true]]);
  const [first] = body.result.packages;
  assert.equal(first.say_net, 'yetti yuz dollar');
  assert.equal(first.say_departure, "o'n yettinchi yanvar");
  assert.deepEqual(body.result.needs_extension, ['selfie']);
  assert.equal(body.result.operators_not_answered, 1);
  assert.equal(body.criteria.nights, 7);
  assert.equal(body.offers, undefined);
});

test('owner voice: the first packages come at once, slower operators are asked for later as the same search', async t => {
  const pending = { id: 'centrum', status: 'pending', count: 0 };
  const { call, searches } = setup(t, { answers: [{ offers: [], operators: [{ id: 'kompas', status: 'pending', count: 0 }, pending] }, { offers: [offer()], operators: [ok('kompas'), pending] },
    { offers: [offer(), offer({ hotel: 'Cheap', price: 800, opId: 'centrum' })], operators: [ok('kompas'), ok('centrum')] }] });
  const { body: { callId } } = await call('bahrom', 'POST', 'session', {});
  const ask = async () => (await call('bahrom', 'POST', 'search', { callId, args: ASK })).body;
  const a = await ask(), b = await ask(), c = await ask();
  assert.deepEqual([a.result.status, a.pending], ['still_searching', 2]);
  assert.deepEqual([b.result.status, b.pending, b.list[0].hotel], ['found', 1, 'Blue Beach']);
  assert.match(b.result.note, /\[SYSTEM\]/);
  assert.deepEqual([c.pending, c.list[0].hotel], [0, 'Cheap']);
  assert.ok(searches.every(s => s.opts.waitMs === 5000));
  for (let i = 0; i < 40; i++) await ask();
  assert.notEqual((await ask()).result.status, 'limit', 'bitta qidiruvning bo\'laklari alohida hisoblanmaydi');
  for (let n = 1; n <= 25; n++) await call('bahrom', 'POST', 'search', { callId, args: Object.assign({ nights: n }, ASK) });
  assert.equal((await ask()).result.status, 'limit');
});

test('owner voice: each agency has its own daily limit, separate from client calls; a failed start is not counted', async t => {
  let fail = true;
  const { call } = setup(t, { env: { VOICE_OWNER_DAILY_CALLS: '1' }, google: () => (fail ? { ok: false, status: 500, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ name: 'auth_tokens/x' }) }) });
  assert.equal((await call('bahrom', 'POST', 'session', {})).status, 502);
  fail = false;
  assert.equal((await call('bahrom', 'POST', 'session', {})).status, 200);
  assert.equal((await call('bahrom', 'POST', 'session', {})).body.error, 'daily_limit');
  assert.equal((await call('boshqa', 'POST', 'session', {})).status, 200);
  const closed = setup(t, { env: { GEMINI_API_KEY: '' } });
  assert.equal((await closed.call('bahrom', 'GET', 'config')).body.ready, false);
  assert.equal((await closed.call('bahrom', 'POST', 'session', {})).body.error, 'no_key');
});

test('owner voice: every text of the microphone panel exists in all three languages', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8');
  const ctx = vm.createContext({ window: {} });
  vm.runInContext(read('i18n.js'), ctx);
  const used = new Set(read('voice-owner.js').match(/'(vo_\w+|chat_\w+|\w+_n)'/g).map(s => s.slice(1, -1)));
  assert.ok(used.size > 30);
  for (const { id } of ctx.window.I18N.LANGS) for (const k of used) assert.ok(ctx.window.I18N.S[id][k], id + ': ' + k);
});
