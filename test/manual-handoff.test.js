'use strict';
// Owner Console: har qidiruv bo'yicha operatorlar nazorati va CAPTCHA chiqqanda ishni xodimga topshirish (vaqtinchalik rejim).
// Hamma operator javoblari SOXTA (fake) — operator saytlariga so'rov yuborilmaydi.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { open } = require('../server/owner/db');
const { createOwnerService } = require('../server/owner/service');
const { createWorkerRegistry } = require('../server/owner/worker-registry');
const { createScheduler } = require('../server/owner/scheduler');
const { createOwnerApi } = require('../server/owner');
const { registerLiveWorkers } = require('../server/owner/live-workers');
const { matchQuote } = require('../server/owner/price-check');
const { createLive, OPERATORS } = require('../server/live');

const futureDate = (n = 40) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const PARAMS = { destination: 'Langkawi', country: 'my', date: futureDate(), nights: 7, adults: 2, childrenAges: [], currency: 'USD' };

async function waitFor(predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.fail('timed out waiting for state');
}
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Kompas — haqiqiy ishchi (live-workers.js) soxta jonli qatlam bilan; iTour — soxta B2B ishchi (iTour hozir ulanmagan)
function fixture(t, { allowResume = [], kompasReplies = ['captcha'] } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'tezbooking-manual-'));
  const database = open(join(directory, 'owner.sqlite'));
  const allowed = new Set(allowResume);
  const service = createOwnerService({ db: database, resumeAllowed: id => allowed.has(id) });
  const workers = createWorkerRegistry();
  const calls = { kompas: 0, itour: 0 };
  const live = {
    OPERATORS: [OPERATORS.find(op => op.id === 'kompas')],
    async searchOne() {
      const reply = kompasReplies[Math.min(calls.kompas, kompasReplies.length - 1)];
      calls.kompas += 1;
      if (reply === 'captcha') return { id: 'kompas', status: 'error', error: 'verification_required', count: 0, offers: [] };
      return { id: 'kompas', status: 'ok', count: 1, offers: [{ opId: 'kompas', hotel: 'Malibest Resort', city: 'Langkawi', price: 1335,
        checkIn: PARAMS.date, nights: 7, hotelNights: 6, meal: 'RO', room: 'Roadside Twin / DBL', tariff: '501', tourKey: '7', avail: 'ok', seats: 'ok' }] };
    }
  };
  registerLiveWorkers({ live, service, workers });
  const itour = service.createWebsite({ name: 'iTour', url: 'https://itour.example/search' }).website;
  service.markWorkerConnected(itour.id, 'b2b');
  workers.register({
    operatorId: itour.id, workerType: 'itour-fake', supports: () => true,
    async execute() {
      calls.itour += 1;
      return { offers: [{ hotelName: 'Berjaya Langkawi', sourceUrl: 'https://itour.example/search', totalPrice: 1402.5, currency: 'USD',
        checkIn: PARAMS.date, nights: 7, adults: 2, children: 0, roomType: 'Deluxe', mealPlan: 'BB', tariff: 'BLOCK', packageId: 'IT-9' }] };
    }
  });
  database.raw.prepare('UPDATE websites SET enabled = 0').run();
  database.raw.prepare("UPDATE websites SET enabled = 1 WHERE id IN ('kompas', ?)").run(itour.id);
  const scheduler = createScheduler({ service, workers, pollMs: 20 });
  t.after(() => { scheduler.close(); database.close(); rmSync(directory, { recursive: true, force: true }); });
  scheduler.start();
  const search = () => service.createSearch({ parameters: PARAMS }, ['kompas', itour.id]).task;
  const opState = (taskId, id) => service.taskOperators(taskId).operators.find(o => o.websiteId === id);
  return { service, database, scheduler, calls, itour, search, opState };
}

test('Kompas CAPTCHA so\'raydi, iTour natija beradi: faqat Kompas to\'xtaydi, qayta urinish yo\'q, "tur topilmadi" deyilmaydi', async t => {
  const f = fixture(t);
  const task = f.search();
  await waitFor(() => ['partial', 'completed', 'failed'].includes(f.service.getTask(task.id).status));
  const kompas = f.opState(task.id, 'kompas'), itour = f.opState(task.id, f.itour.id);
  assert.equal(itour.state, 'found');
  assert.equal(itour.offersFound, 1, 'tayyor natija darhol ko\'rinadi');
  assert.equal(kompas.state, 'manual_required');
  assert.notEqual(kompas.state, 'no_tours');
  assert.equal(kompas.offersFound, 0);
  assert.equal(kompas.manualCheck.status, 'pending');
  assert.equal(kompas.officialUrl, 'https://online.uz.kompastour.com/search_tour', 'operatorning rasmiy sahifasi');
  assert.ok(kompas.durationMs >= 0 && kompas.lastAttemptAt > 0);
  assert.equal(f.service.getTask(task.id).status, 'partial');
  await sleep(200);   // retry_limit = 2 bo'lsa ham CAPTCHA'dan keyin avtomatik qayta urinish yo'q
  assert.equal(f.calls.kompas, 1, 'CAPTCHA qayta-qayta so\'rov yubormaydi');
  assert.equal(f.service.listManualChecks({ status: 'pending' }).length, 1);
  assert.equal(itour.pricesVerified, 0, '"Paket topildi" — "Narx tasdiqlandi" emas');
  // Boshqa qidiruvning holati aralashmaydi: yangi qidiruv — o'z ijrolari va o'z holati
  const other = f.search();
  await waitFor(() => ['partial', 'completed', 'failed'].includes(f.service.getTask(other.id).status));
  assert.equal(f.service.taskOperators(other.id).operators.length, 2);
  assert.equal(f.service.listManualChecks({ taskId: task.id }).length, 1, 'birinchi qidiruvning topshiriqlari o\'zgarmaydi');
});

test('Ruxsatli integratsiya: ikki marta tasdiq bitta ish; eski tasdiq yangi qidiruv yaratmaydi', async t => {
  const f = fixture(t, { allowResume: ['kompas'], kompasReplies: ['captcha', 'ok'] });
  const task = f.search();
  await waitFor(() => f.opState(task.id, 'kompas').state === 'manual_required');
  const check = f.opState(task.id, 'kompas').manualCheck;
  const executions = () => f.database.raw.prepare('SELECT COUNT(*) AS n FROM worker_executions').get().n;
  const before = executions();
  const first = f.service.confirmManualCheck(check.id, 'owner@example.com');
  const second = f.service.confirmManualCheck(check.id, 'owner@example.com');
  assert.equal(first.resumed, true);
  assert.equal(second.duplicate, true, 'ikkinchi bosish — takror');
  assert.equal(executions(), before, 'yangi ijro (qidiruv) ochilmadi');
  f.scheduler.wake();
  await waitFor(() => f.opState(task.id, 'kompas').state === 'found');
  assert.equal(f.calls.kompas, 2, 'faqat bitta qayta so\'rov');
  assert.equal(f.service.confirmManualCheck(check.id, 'owner@example.com').duplicate, true, 'eski tasdiq');
  await sleep(100);
  assert.equal(f.calls.kompas, 2);
  assert.equal(f.service.getTask(task.id).status, 'completed');
  // CAPTCHA'dan o'tilgani narx tasdig'i emas
  assert.equal(f.opState(task.id, 'kompas').pricesVerified, 0);
});

test('Operator ruxsat bermagan: tasdiqdan keyin ham avtomatik qidiruv yo\'q — "Qo\'lda tekshiriladi"; bekor qilish', async t => {
  const f = fixture(t);
  const task = f.search();
  await waitFor(() => f.opState(task.id, 'kompas').state === 'manual_required');
  const check = f.opState(task.id, 'kompas').manualCheck;
  const res = f.service.confirmManualCheck(check.id, 'owner@example.com');
  assert.equal(res.resumed, false);
  assert.equal(f.opState(task.id, 'kompas').state, 'manual_check');
  await sleep(150);
  assert.equal(f.calls.kompas, 1);
  assert.equal(f.service.cancelManualCheck(check.id, 'owner@example.com').cancelled, true);
  assert.equal(f.opState(task.id, 'kompas').state, 'manual_cancelled');
  assert.equal(f.service.cancelManualCheck(check.id, 'owner@example.com').duplicate, true);
});

test('Bekor qilingan qidiruvning tasdig\'i ishni qayta ochmaydi', async t => {
  const f = fixture(t, { allowResume: ['kompas'] });
  const task = f.search();
  await waitFor(() => f.opState(task.id, 'kompas').state === 'manual_required');
  const check = f.opState(task.id, 'kompas').manualCheck;
  f.scheduler.cancelTask(task.id);
  const res = f.service.confirmManualCheck(check.id, 'owner@example.com');
  assert.ok(res.duplicate || res.error === 'check_stale');
  await sleep(100);
  assert.equal(f.calls.kompas, 1);
});

// ---------- API: faqat vakolatli xodim ----------
function apiFor(service, scheduler) {
  const auth = { enabled: true, ownerOf: req => ({ owner: { email: 'owner@example.com' }, viewer: { email: 'viewer@example.com', role: 'viewer' } })[req.headers['x-test-user']] || null };
  return createOwnerApi({ service, auth, scheduler, readBody: async req => req.body, clientIp: () => '127.0.0.1',
    sendJson: (res, status, value) => { res.status = status; res.body = value; } });
}
async function call(api, user, method, route, body) {
  const req = { method, headers: { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-test-user': user }, body: JSON.stringify(body || {}) };
  const res = { setHeader() {} };
  await api.handle(req, res, '/api/owner' + route, new URL('http://localhost:3000/api/owner' + route));
  return res;
}

test('API: ruxsatsiz xodim davom ettira olmaydi; audit — qidiruv ID, operator, holat, vaqt, kim (sirlarsiz)', async t => {
  const f = fixture(t, { allowResume: ['kompas'], kompasReplies: ['captcha', 'ok'] });
  const api = apiFor(f.service, f.scheduler);
  const task = f.search();
  await waitFor(() => f.opState(task.id, 'kompas').state === 'manual_required');
  const check = f.opState(task.id, 'kompas').manualCheck;
  assert.equal((await call(api, undefined, 'POST', `/manual-checks/${check.id}/confirm`)).status, 401);
  assert.equal((await call(api, 'viewer', 'POST', `/manual-checks/${check.id}/confirm`)).status, 403);
  assert.equal((await call(api, 'viewer', 'GET', `/searches/${task.id}/operators`)).status, 403);
  await sleep(100);
  assert.equal(f.calls.kompas, 1, 'ruxsatsiz tasdiq ishni davom ettirmadi');
  const view = await call(api, 'owner', 'GET', `/searches/${task.id}/operators`);
  assert.equal(view.status, 200);
  assert.equal(view.body.operators.length, 2);
  const opened = await call(api, 'owner', 'POST', `/manual-checks/${check.id}/open`);
  assert.equal(opened.body.url, 'https://online.uz.kompastour.com/search_tour');
  const ok = await call(api, 'owner', 'POST', `/manual-checks/${check.id}/confirm`);
  assert.equal(ok.body.resumed, true);
  assert.equal((await call(api, 'owner', 'POST', `/manual-checks/${check.id}/confirm`)).body.duplicate, true);
  await waitFor(() => f.opState(task.id, 'kompas').state === 'found');
  const audit = (await call(api, 'owner', 'GET', `/searches/${task.id}/audit`)).body.audit;
  const actions = audit.map(a => a.action);
  ['manual_required', 'manual_opened', 'manual_confirmed_resume', 'manual_confirm_ignored'].forEach(a => assert.ok(actions.includes(a), a));
  const confirmed = audit.find(a => a.action === 'manual_confirmed_resume');
  assert.deepEqual([confirmed.taskId, confirmed.websiteId, confirmed.actor, confirmed.status], [task.id, 'kompas', 'owner@example.com', 'resuming']);
  assert.ok(confirmed.at > 0);
  const text = JSON.stringify(f.database.raw.prepare('SELECT * FROM owner_audit').all());
  assert.doesNotMatch(text, /password|token|cookie|captcha_answer/i);
});

// ---------- Narx: "paket topildi" ≠ "narx tasdiqlandi" ----------
test('Narx faqat aynan shu paketning operator jami summasi va valyutasi bilan tasdiqlanadi', async t => {
  const f = fixture(t);
  const task = f.search();
  await waitFor(() => f.opState(task.id, f.itour.id).state === 'found');
  const offer = f.service.getTask(task.id).offers[0];
  assert.equal(offer.verificationStatus, 'unverified');
  const quote = { hotelName: 'Berjaya Langkawi', checkIn: PARAMS.date, nights: 7, roomType: 'Deluxe', mealPlan: 'BB', adults: 2, children: 0,
    tariff: 'BLOCK', packageId: 'IT-9', totalPrice: 1402.5, currency: 'USD' };
  assert.equal(f.service.confirmOfferPrice(offer.id, Object.assign({}, quote, { tariff: 'PROMO' }), 'owner@example.com').verified, false, 'boshqa tarif');
  assert.equal(f.service.confirmOfferPrice(offer.id, Object.assign({}, quote, { totalPrice: 1402 }), 'owner@example.com').verified, false, 'yaxlitlangan summa');
  assert.equal(f.service.confirmOfferPrice(offer.id, Object.assign({}, quote, { currency: 'EUR' }), 'owner@example.com').verified, false, 'boshqa valyuta');
  assert.equal(f.service.getTask(task.id).offers[0].verificationStatus, 'unverified');
  assert.equal(f.service.confirmOfferPrice(offer.id, quote, 'owner@example.com').verified, true);
  assert.equal(f.opState(task.id, f.itour.id).pricesVerified, 1);
  assert.deepEqual(matchQuote({ hotelName: 'X', checkIn: '2030-01-01', nights: 7, roomType: 'A', mealPlan: 'RO', adults: 2, children: 0, totalPrice: 100, currency: 'USD', hotelNights: 6 },
    { hotelName: 'X', checkIn: '2030-01-01', nights: 7, roomType: 'A', mealPlan: 'RO', adults: 2, children: 0, totalPrice: 100, currency: 'USD', hotelNights: 7 }).mismatches, ['hotelNights'], '"6+1" va 7 kecha — boshqa paket');
});

// ---------- Jonli qatlam: CAPTCHA'dan keyin operatorga qayta so'rov yuborilmaydi ----------
test('Jonli qatlam: CAPTCHA pauzasida operatorga so\'rov ketmaydi (soxta operator)', async () => {
  let requests = 0;
  const live = createLive({
    sendJson: () => {}, env: {}, refreshMs: 0, now: () => Date.parse('2030-01-01T10:00:00Z'),
    operators: [{ id: 'kompas', search: 'https://a.example/search_tour' }],
    searches: { tours: async () => { requests += 1; throw Object.assign(new Error('captcha'), { code: 'LIVE_VERIFICATION_REQUIRED' }); },
      hotels: async () => ({ offers: [] }), flights: async () => ({ offers: [] }) },
    config: { globalConcurrency: 2, operatorConcurrency: 1, maxQueue: 10, perClientRate: 100, globalRate: 100, tourTickets: false }
  });
  try {
    const params = { country: 'my', date: '2030-01-10', nights: '7', adults: '2', window: '0' };
    const a = await live.searchOne('tours', 'kompas', params);
    const b = await live.searchOne('tours', 'kompas', params);
    assert.equal(a.error, 'verification_required');
    assert.equal(b.error, 'verification_required');
    assert.equal(requests, 1, 'ikkinchi qidiruv operatorga bormadi');
  } finally { live.stop(); }
});

// ---------- Barcha ulangan operatorlar bir xil oqimda ----------
test('Barcha ulangan operatorlar: CAPTCHA — verification_required (xodimga), "tur topilmadi" emas', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tezbooking-manual-all-'));
  const database = open(join(directory, 'owner.sqlite'));
  t.after(() => { database.close(); rmSync(directory, { recursive: true, force: true }); });
  const service = createOwnerService({ db: database });
  const workers = createWorkerRegistry();
  const ops = OPERATORS.filter(op => !op.loginOnly);
  const registered = registerLiveWorkers({ service, workers, live: {
    OPERATORS: ops, async searchOne(_k, id) { return { id, status: 'ok', stale: true, error: 'verification_required', offers: [{ hotel: 'Old', price: 1 }] }; }
  } });
  assert.ok(registered.length >= 13, registered.join(','));
  for (const id of registered) {
    const adapter = workers.get(id);
    const ctx = { task: { parameters: PARAMS }, signal: new AbortController().signal, log() {} };
    await assert.rejects(adapter.execute(ctx), e => e.code === 'verification_required', id + ': eski paketlar "topildi" deb berilmaydi');
  }
});
