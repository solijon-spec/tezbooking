'use strict';

// Bron so'rovlari (server/bookings.js + server/db.js): har firmaniki alohida, narx serverdan, jonli xabar faqat egasiga.
// 2026-12-06 audit: takroriy bron javobi boshqa firma yozuvini qaytarardi, bir firmaning broni boshqa firmalarda turni
// yashirardi, narx brauzerdan olinardi, jonli oqimga loginsiz ulanib bo'lardi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { open } = require('../server/db');
const { createBookingsApi } = require('../server/bookings');

const KEY = 'Lh1|kompas.std.BB.x1|2027-01-10|7|2||1|';

function setup(t, { verify = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-bookings-'));
  const db = open(path.join(dir, 'tezbooking.db'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  const ins = db.raw.prepare('INSERT INTO agencies (id, name, login, pass_hash, status, paid_until, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  ins.run('A1', 'Alfa Tour', 'alfa', 'x', 'active', now + 86400000, now);
  ins.run('B2', 'Beta Travel', 'beta', 'x', 'active', now + 86400000, now);
  const agencies = { A1: { id: 'A1', name: 'Alfa Tour' }, B2: { id: 'B2', name: 'Beta Travel' } };
  const accounts = { agencyOf: (req) => agencies[req.agency] || null, isActive: () => true };
  const api = createBookingsApi({
    db, accounts, verify,
    readBody: async (req) => JSON.stringify(req.body),
    sendJson: (res, status, body) => { res.statusCode = status; res.body = body; },
    isAdmin: (req) => req.admin === true
  });
  const call = async (method, pathname, { agency, body, query = '', admin } = {}) => {
    const req = Object.assign(new EventEmitter(), { method, agency, admin, body, headers: { 'content-type': 'application/json' } });
    const res = { statusCode: 0, body: null };
    await api.handle(req, res, pathname, new URL('http://x' + pathname + query));
    return res;
  };
  return { db, api, call };
}

const booking = (extra) => Object.assign({ key: KEY, product: 'tour', title: 'Red Castle Hotel', op: 'Kompas Tour', price: 1000 }, extra);

test('bookings: each agency has its own record — another agency is neither blocked nor shown the first one', async t => {
  const { call } = setup(t);
  const a = await call('POST', '/api/bookings', { agency: 'A1', body: booking() });
  assert.equal(a.statusCode, 201);
  assert.equal(a.body.booking.status, 'requested', 'a TezBooking record is a booking request, not a confirmed booking');
  const b = await call('POST', '/api/bookings', { agency: 'B2', body: booking({ price: 1001 }) });
  assert.equal(b.statusCode, 201, 'the same package is not hidden or blocked for another agency');

  const again = await call('POST', '/api/bookings', { agency: 'B2', body: booking() });
  assert.equal(again.statusCode, 409);
  assert.equal(again.body.booking.price, 1001, 'the duplicate answer is the agency\'s own record');
  assert.ok(!('agencyId' in again.body.booking) && !('id' in again.body.booking));

  const listA = await call('GET', '/api/bookings', { agency: 'A1' });
  assert.deepEqual(listA.body.bookings.map(x => [x.key, x.price, x.mine]), [[KEY, 1000, true]]);
  const guest = await call('GET', '/api/bookings', {});
  assert.deepEqual(guest.body.bookings, [], 'a guest sees no bookings (not even keys)');
});

test('bookings: cancelling and booking again makes a new record — the history does not mix', async t => {
  const { call } = setup(t);
  await call('POST', '/api/bookings', { agency: 'A1', body: booking() });
  assert.equal((await call('POST', '/api/bookings/cancel', { agency: 'B2', body: { key: KEY } })).statusCode, 404, 'another agency cannot cancel it');
  assert.equal((await call('POST', '/api/bookings/cancel', { agency: 'A1', body: { key: KEY } })).statusCode, 200);
  assert.equal((await call('POST', '/api/bookings', { agency: 'A1', body: booking({ price: 990 }) })).statusCode, 201);
  const h = await call('GET', '/api/bookings/history', { agency: 'A1', query: '?key=' + encodeURIComponent(KEY) });
  assert.deepEqual(h.body.events.map(e => e.type), ['created'], 'only the new record\'s history');
  assert.equal((await call('GET', '/api/bookings/history', { agency: 'B2', query: '?key=' + encodeURIComponent(KEY) })).statusCode, 404);
});

test('bookings: the price comes from the server\'s own search result; sold out or unknown packages are refused', async t => {
  let answer = { status: 'ok', price: 1062.5 };
  const seen = [];
  const { call } = setup(t, { verify: async (agency, v) => { seen.push([agency.id, v.opId]); return answer; } });
  const v = { kind: 'tours', params: { country: 'ae', date: '2027-01-10', nights: 7, adults: 2 }, opId: 'kompas', hotel: 'Red Castle Hotel', room: 'Deluxe', meal: 'RO', checkIn: '2027-01-10' };
  const ok = await call('POST', '/api/bookings', { agency: 'A1', body: booking({ price: 1, verify: v }) });
  assert.equal(ok.statusCode, 201);
  assert.equal(ok.body.booking.price, 1062.5, 'the browser\'s price (1) is not trusted');
  assert.equal(ok.body.booking.priceChecked, true);
  assert.deepEqual(seen, [['A1', 'kompas']]);

  answer = { status: 'sold_out', price: 1062.5 };
  const sold = await call('POST', '/api/bookings', { agency: 'B2', body: booking({ verify: v }) });
  assert.deepEqual([sold.statusCode, sold.body.error], [409, 'not_available']);
  answer = { status: 'not_found' };
  const gone = await call('POST', '/api/bookings', { agency: 'B2', body: booking({ verify: v }) });
  assert.deepEqual([gone.statusCode, gone.body.error], [409, 'recheck']);
});

test('events: no stream without login; an agency hears only its own changes, the admin hears all', async t => {
  const { api, call } = setup(t);
  const stream = async (who) => {
    const req = Object.assign(new EventEmitter(), { method: 'GET', agency: who === 'admin' ? undefined : who, admin: who === 'admin', headers: {} });
    const res = { statusCode: 0, chunks: [], writeHead(code) { this.statusCode = code; }, write(s) { this.chunks.push(s); } };
    await api.handle(req, res, '/api/events', new URL('http://x/api/events'));
    return { req, res, events: () => res.chunks.filter(c => c.startsWith('event: bookings')).length };
  };
  const anon = await stream(undefined);
  assert.equal(anon.res.statusCode, 401);
  const a = await stream('A1'), b = await stream('B2'), admin = await stream('admin');
  assert.equal(a.res.statusCode, 200);
  await call('POST', '/api/bookings', { agency: 'A1', body: booking() });
  assert.deepEqual([a.events(), b.events(), admin.events()], [1, 0, 1]);
  api.notify('account');                                    // firmasiz (masalan, yangi firma ro'yxatdan o'tdi) — faqat admin
  assert.deepEqual([a.events(), b.events(), admin.events()], [1, 0, 2]);
  [a, b, admin].forEach(s => s.req.emit('close'));
});
