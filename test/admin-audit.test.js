'use strict';

// Owner panel jurnali (2026-12-06 audit): kirish, noto'g'ri parol va o'zgartiruvchi amallar bazaga yoziladi;
// parol hech qachon yozilmaydi; jurnal Xavfsizlik bo'limida (GET /api/admin/security → audit) ko'rinadi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { open } = require('../server/db');
const { createAdminApi } = require('../server/admin');

test('admin audit log: logins, failed logins and actions are recorded without secrets', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-audit-'));
  const db = open(path.join(dir, 'tezbooking.db'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now();
  db.raw.prepare('INSERT INTO agencies (id, name, login, pass_hash, status, paid_until, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('A1', 'Alfa Tour', 'alfa', 'x', 'active', now + 86400000, now);
  const made = db.createBooking({ key: 'Lh1|kompas.std.BB.x1|2027-01-10|7|2||1|', product: 'tour', title: 'Kemer', op: 'kompas', price: 900, agencyId: 'A1' });
  const bookingId = made.booking.id;

  const api = createAdminApi({
    db, password: 'Owner-Secret-123', notify: () => {}, accounts: { listPayments: () => [], agencyCount: () => ({}) },
    readBody: async (req) => JSON.stringify(req.body),
    sendJson: (res, status, body) => { res.statusCode = status; res.body = body; res.emit('finish'); }
  });
  const call = async (method, route, { body, cookie } = {}) => {
    const req = { method, body, headers: { 'content-type': 'application/json', cookie: cookie || '' }, socket: { remoteAddress: '203.0.113.9' } };
    const res = Object.assign(new EventEmitter(), { statusCode: 0, body: null, headers: {}, setHeader(k, v) { this.headers[k] = v; } });
    await api.handle(req, res, '/api/admin' + route, new URL('http://x/api/admin' + route));
    return res;
  };

  assert.equal((await call('POST', '/login', { body: { password: 'wrong-guess' } })).statusCode, 401);
  const ok = await call('POST', '/login', { body: { password: 'Owner-Secret-123' } });
  assert.equal(ok.statusCode, 200);
  const cookie = String(ok.headers['Set-Cookie']).split(';')[0];
  assert.equal((await call('POST', '/confirm', { body: { id: bookingId }, cookie })).statusCode, 200);
  const sec = await call('GET', '/security', { cookie });
  const log = sec.body.audit;
  assert.ok(Array.isArray(log));
  const acts = log.map(e => e.action + ':' + e.ok);
  assert.ok(acts.includes('login:false'), 'noto\'g\'ri parol yozildi');
  assert.ok(acts.includes('login:true'), 'kirish yozildi');
  const conf = log.find(e => e.action === 'POST /confirm');
  assert.ok(conf && conf.ok && conf.target.includes('id=' + bookingId), 'amal va yozuv id si');
  assert.ok(log.every(e => e.ip === '203.0.113.9'));
  const raw = JSON.stringify(db.raw.prepare('SELECT * FROM admin_log').all());
  assert.ok(!raw.includes('Owner-Secret-123') && !raw.includes('wrong-guess'), 'parollar jurnalga tushmaydi');
});
