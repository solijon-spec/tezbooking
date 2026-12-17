'use strict';

// Firma kengaytmasi ulangan bo'lsa — agencyContext.ops() operatorlarga transport (brauzer orqali olish) biriktiradi.
// Ulanmagan bo'lsa — transport yo'q (server o'zi oladi). Transport haqiqatan agent-ko'prikdan o'tishini ham tekshiramiz.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createSecretBox } = require('../server/secret-box');
const { createOperatorLinks } = require('../server/operators');
const { createAccounts } = require('../server/accounts');
const { createAgentBridge, browserFetch } = require('../server/agent-bridge');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tezbooking-opx-'));
  const db = require('../server/db').open(path.join(dir, 'test.db'));
  t.after(() => { try { db.raw.close(); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  const accounts = createAccounts({ db, sendJson: () => {}, readBody: async () => '' });
  const a = accounts.createAgency({ name: 'Sayyoh Travel', login: 'sayyoh' }, 'admin').agency;
  const live = {
    OPERATORS: [{ id: 'kompas', name: 'Kompas Tour', search: 'https://a.example/search_tour' }],
    forgetAgency: () => {}
  };
  const box = createSecretBox({ key: crypto.randomBytes(32) });
  const bridge = createAgentBridge({ pollMs: 20 });
  const links = createOperatorLinks({ db, box, live, accounts, bridge, verify: async () => ({ ok: true }) });
  links.connect(a.id, 'kompas', 'agency-login', 'agency-pass');   // login + shifrlangan parol saqlanadi
  return { a, links, bridge };
}

// Kengaytmani "ulangan" holatiga keltirish: kod -> token -> bitta claim (lastSeen qo'yadi)
async function connectExtension(bridge, agencyId) {
  const token = bridge.pair(bridge.issueCode(agencyId).code).token;
  await bridge.claim(token);           // lastSeen = now -> connected() true
  return token;
}

test('operators: kengaytma ulanmagan bo\'lsa operatorda transport yo\'q (server o\'zi oladi)', t => {
  const { a, links, bridge } = setup(t);
  assert.strictEqual(bridge.connected(a.id), false);
  const ops = links.agencyContext(a.id).ops();
  assert.strictEqual(ops.length, 1);
  assert.strictEqual(ops[0].id, 'kompas');
  assert.strictEqual(ops[0].transport, undefined);
});

test('operators: kengaytma ulangan bo\'lsa operatorga transport biriktiriladi, sig o\'zgaradi', async t => {
  const { a, links, bridge } = setup(t);
  const before = links.agencyContext(a.id).sig;
  await connectExtension(bridge, a.id);
  assert.strictEqual(bridge.connected(a.id), true);

  const ctx = links.agencyContext(a.id);
  assert.notStrictEqual(ctx.sig, before, 'ulanish holati sig\'ga ta\'sir qiladi (kesh yangilanadi)');
  const op = ctx.ops()[0];
  assert.strictEqual(typeof op.transport, 'function');
});

test('operators: biriktirilgan transport haqiqatan agent-ko\'prikdan (brauzerdan) o\'tadi', async t => {
  const { a, links, bridge } = setup(t);
  const token = await connectExtension(bridge, a.id);
  const op = links.agencyContext(a.id).ops()[0];

  // transport'ni chaqiramiz; parallelda "kengaytma" vazifani olib natija qaytaradi
  const respP = op.transport('https://a.example/search_tour', { method: 'GET', headers: { Accept: 'text/html' } });

  // kengaytma: vazifani claim qilib, brauzerdan olgandek natija beradi
  const jobs = await bridge.claim(token);
  assert.strictEqual(jobs.length, 1);
  assert.strictEqual(jobs[0].url, 'https://a.example/search_tour');
  bridge.deliver(token, jobs[0].id, { status: 200, body: '<html>jonli paket</html>' });

  const resp = await respP;
  assert.strictEqual(resp.ok, true);
  assert.strictEqual(resp.status, 200);
  assert.strictEqual(await resp.text(), '<html>jonli paket</html>');
  assert.deepStrictEqual(resp.headers.getSetCookie(), [], 'cookie brauzerda — serverga qaytmaydi');
});

test('operators: kengaytma offline bo\'lsa transport darhol xato beradi (eski paket emas)', async t => {
  const { bridge } = setup(t);
  // Ulanmagan agentlik uchun browserFetch darhol agent_offline bilan reject qiladi (timeout kutmaydi)
  const fetchViaBrowser = browserFetch(bridge, 'UNCONNECTED');
  await assert.rejects(() => fetchViaBrowser('https://a.example/x'), /offline/);
});
