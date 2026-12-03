'use strict';

// Bot o'zi tiklanadi: Telegram tokenni vaqtincha rad etsa yoki ishga tushishda aloqa bo'lmasa — butunlay to'xtamaydi
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTelegramBot } = require('../server/telegram/bot');
const { createAccounts } = require('../server/accounts');

function setup(t, plan) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-tg-'));
  const db = require('../server/db').open(path.join(dir, 'test.db'));
  const accounts = createAccounts({ db, sendJson: () => {}, readBody: async () => '' });
  const calls = [];
  const api = {
    call: async (method) => {
      calls.push(method);
      const r = await plan(method, calls);
      if (r instanceof Error) throw r;
      if (r !== undefined) return r;
      if (method === 'getMe') return { id: 1, username: 'tezbooking_bot' };
      if (method === 'getUpdates') { await new Promise(x => setTimeout(x, 10)); return []; }
      if (method === 'getUserProfilePhotos') return { total_count: 1 };
      return true;
    }
  };
  const quiet = { log() {}, warn() {}, error() {} };
  const bot = createTelegramBot({ token: 'x', db, accounts, live: {}, root: path.join(__dirname, '..'), log: quiet, apiImpl: api, rejectedRetryMs: 20 });
  t.after(async () => {
    bot.stop();
    await new Promise(r => setTimeout(r, 60));
    db.raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { bot, calls };
}
const tgError = (code) => Object.assign(new Error('tg ' + code), { code });
const until = async (fn) => { for (let i = 0; i < 200 && !fn(); i++) await new Promise(r => setTimeout(r, 10)); return fn(); };

test('bot keeps trying after Telegram rejects the token and recovers by itself', async t => {
  let rejected = true;
  const { bot } = setup(t, (m) => (rejected && (m === 'getMe' || m === 'getUpdates') ? tgError(401) : undefined));
  await bot.start();
  assert.deepStrictEqual({ ok: bot.status().ok, error: bot.status().error }, { ok: false, error: 'token' });
  rejected = false;
  assert.ok(await until(() => bot.status().ok), 'works again without a restart');
  assert.strictEqual(bot.username(), 'tezbooking_bot');
});

test('bot learns its own name later when the network was down at start', async t => {
  let first = true;
  const { bot } = setup(t, (m) => { if (m === 'getMe' && first) { first = false; return tgError('ECONNRESET'); } return undefined; });
  await bot.start();
  assert.ok(await until(() => bot.username() === 'tezbooking_bot'));
  assert.ok(await until(() => bot.status().ok));
});
