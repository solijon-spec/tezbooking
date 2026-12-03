'use strict';

// To'lov cheki: firma yuboradi → owner (panel yoki Telegram) tasdiqlaydi → narxlar ochiladi
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAccounts } = require('../server/accounts');
const { createReceipts } = require('../server/receipts');
const { createPaymentDesk } = require('../server/telegram/payments');

const JPEG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(200, 1)]).toString('base64');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-pay-'));
  const db = require('../server/db').open(path.join(dir, 'test.db'));
  t.after(() => { db.raw.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const accounts = createAccounts({
    db, paywall: true, receipts: createReceipts({ dir: path.join(dir, 'receipts') }),
    sendJson: (res, status, body) => { res.status = status; res.body = body; }, readBody: async (req) => req.body || ''
  });
  const call = async (route, body, cookie) => {
    const res = { setHeader(k, v) { if (k === 'Set-Cookie') this.cookie = v.split(';')[0]; } };
    await accounts.handle({ method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie: cookie || '' }, body: body ? JSON.stringify(body) : '', socket: { remoteAddress: '10.0.0.9' } }, res, '/api/agency' + route);
    return res;
  };
  const firm = async (login) => {
    const a = accounts.createAgency({ name: 'Firma ' + login, login, password: 'Parol2026x' }, 'admin').agency;
    return { a, cookie: (await call('/login', { login, password: 'Parol2026x' })).cookie };
  };
  const gate = (cookie) => accounts.priceGate({ headers: { cookie: cookie || '' } });
  return { db, accounts, call, firm, gate };
}

test('prices stay closed until the owner confirms the payment', async t => {
  const { accounts, call, firm, gate } = setup(t);
  const f = await firm('sayyoh');
  assert.strictEqual(gate().status, 401, 'visitor');
  assert.strictEqual(gate(f.cookie).status, 402, 'signed in, not paid');
  const pay = (await call('/pay', { tariff: 'm3' }, f.cookie)).body.payment;
  assert.strictEqual(gate(f.cookie).status, 402, 'a request alone opens nothing');
  const events = [];
  accounts.setOnPayment((type, p) => events.push(type + ':' + p.id));
  assert.strictEqual((await call('/receipt', { id: pay.id, image: 'data:image/jpeg;base64,' + JPEG }, f.cookie)).status, 200);
  assert.strictEqual(gate(f.cookie).status, 402, 'a receipt alone opens nothing');
  assert.deepStrictEqual(events, ['receipt:' + pay.id]);
  assert.ok(accounts.receiptOf(pay.id).file.endsWith('.jpg'));
  assert.strictEqual((await call('/pay', { tariff: 'm6' }, f.cookie)).status, 409, 'no second request while a receipt is checked');
  assert.ok(accounts.confirmPayment(pay.id, 'panel'));
  assert.strictEqual(gate(f.cookie), null, 'open after confirmation');
  assert.strictEqual(accounts.confirmPayment(pay.id), null, 'cannot be confirmed twice');
});

test('receipt upload: only own open payment and only real images', async t => {
  const { call, firm } = setup(t);
  const a = await firm('birinchi'), b = await firm('ikkinchi');
  const pay = (await call('/pay', { tariff: 'm3' }, a.cookie)).body.payment;
  assert.strictEqual((await call('/receipt', { id: pay.id, image: JPEG }, b.cookie)).status, 409, 'another agency');
  assert.strictEqual((await call('/receipt', { id: pay.id, image: JPEG })).status, 401);
  for (const image of ['<script>', Buffer.from('<svg onload=alert(1)></svg>.......').toString('base64'), '', null, 42]) {
    assert.strictEqual((await call('/receipt', { id: pay.id, image }, a.cookie)).status, 400);
  }
  assert.strictEqual((await call('/receipt', { id: '../../etc/passwd', image: JPEG }, a.cookie)).status, 409);
});

test('rejection gives the agency a reason and prices stay closed', async t => {
  const { accounts, call, firm, gate } = setup(t);
  const f = await firm('rad');
  const pay = (await call('/pay', { tariff: 'm3' }, f.cookie)).body.payment;
  assert.ok(accounts.cancelPayment(pay.id, 'not_received', 'panel'));
  assert.strictEqual((await call('/me', null, f.cookie)).body.payments[0].reason, 'not_received');
  assert.strictEqual(gate(f.cookie).status, 402);
  assert.strictEqual(accounts.confirmPayment(pay.id), null, 'a rejected payment cannot be confirmed');
});

test('Telegram: only the linked owner can confirm, in two steps', async t => {
  const { db, accounts, call, firm, gate } = setup(t);
  const sent = [];
  const api = { call: async (m, p) => { sent.push([m, p]); return true; }, upload: async (m, p) => { sent.push([m, p]); return true; } };
  const desk = createPaymentDesk({ api, accounts, raw: db.raw, log: { error() {} } });
  accounts.setOnPayment(desk.onPayment);
  const f = await firm('tgfirma');
  const pay = (await call('/pay', { tariff: 'm3' }, f.cookie)).body.payment;

  const code = accounts.ownerCode();
  await desk.link({ chat: { id: 5 }, from: { id: 5 } }, '00000000');
  assert.strictEqual(accounts.ownerChats().length, 0, 'wrong code links nobody');
  await desk.link({ chat: { id: 7 }, from: { id: 7, first_name: 'Owner' } }, code);
  await desk.link({ chat: { id: 8 }, from: { id: 8 } }, code);
  assert.deepStrictEqual(accounts.ownerChats().map(x => x.id), ['7'], 'the code works once');

  await call('/receipt', { id: pay.id, image: JPEG }, f.cookie);
  await new Promise(r => setTimeout(r, 10));
  assert.ok(sent.some(([m, p]) => m === 'sendPhoto' && String(p.chat_id) === '7'), 'the owner gets the receipt');

  const press = (user, step, chat = user) => desk.callback({ id: 'x', data: 'pay:' + step + ':' + pay.id, from: { id: user }, message: { chat: { id: chat }, message_id: 1 } });
  await press(8, 'y');
  await press(8, 'y', 7);
  assert.strictEqual(gate(f.cookie).status, 402, 'a stranger cannot confirm');
  await press(7, 'a');
  assert.strictEqual(gate(f.cookie).status, 402, 'the first press only asks');
  await press(7, 'y');
  assert.strictEqual(gate(f.cookie), null);
  assert.strictEqual(accounts.paymentById(pay.id).by, 'telegram');
});
