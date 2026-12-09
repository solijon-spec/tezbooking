'use strict';

// scripts/secret-scan.js: sir topilsa tekshiruv yiqiladi, lekin qiymat chiqishga tushmaydi.
// Faqat soxta kalitlar: ular test paytida tasodifiy yasaladi (manba kodida kalit ko'rinishidagi qator yo'q).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync, execFileSync } = require('node:child_process');

const SCANNER = path.resolve(__dirname, '..', 'scripts', 'secret-scan.js');
const rand = (n) => crypto.randomBytes(n).toString('base64').replace(/[^A-Za-z0-9]/g, 'q').slice(0, n);

function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-scan-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const g = (...a) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...a], { cwd: dir, stdio: 'pipe' });
  g('init', '-q');
  g('config', 'user.email', 'scan@test.invalid');
  g('config', 'user.name', 'scan-test');
  const scan = (...args) => {
    const r = spawnSync(process.execPath, [SCANNER, ...args], { cwd: dir, encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  return { dir, g, scan, write: (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); } };
}

test('secret-scan: staged API key and bot token fail the check without printing them', t => {
  const r = repo(t);
  const key = 'sk-ant-api03-' + rand(40);
  const bot = '1234567890:AA' + rand(33);
  r.write('server/config.js', `const KEY = '${key}';\nconst BOT = "${bot}";\n`);
  r.g('add', '.');
  const res = r.scan('--staged');
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /server\/config\.js:1 {2}anthropic_key/);
  assert.match(res.out, /server\/config\.js:2 {2}telegram_bot_token/);
  assert.ok(!res.out.includes(key) && !res.out.includes(key.slice(13, 30)), 'kalit chiqishga tushmaydi');
  assert.ok(!res.out.includes(bot) && !res.out.includes(bot.slice(12)), 'token chiqishga tushmaydi');
});

test('secret-scan: .env, database, key files and real env values are blocked; placeholders pass', t => {
  const r = repo(t);
  const pw = 'Pw' + rand(14);
  r.write('.env', 'ADMIN_PASSWORD=' + pw + '\n');
  r.write('data/tezbooking.db', 'x');
  r.write('deploy/server.pem', 'x');
  r.write('notes/setup.txt', 'OPERATOR_KOMPAS_PASSWORD=' + pw + '\n');
  r.write('.env.example', 'ANTHROPIC_API_KEY=\nADMIN_PASSWORD=\nTELEGRAM_BOT_TOKEN=...\nOWNER_PASSWORD_HASH=<npm run owner:password>\n');
  r.write('deploy/setup.sh', 'ADMIN_PASSWORD=$ADMIN_PW\nOPERATOR_KOMPAS_LOGIN=${KOMPAS_LOGIN}\n');
  r.write('test/a.test.js', "const k = 'sk-ant-api03-FAKE-" + rand(30) + "';\nconst t = '" + '9876543210:AA' + rand(33) + "'; // secret-scan: allow\n");
  r.g('add', '-f', '.');
  const res = r.scan('--staged');
  assert.equal(res.code, 1);
  for (const f of ['.env', 'data/tezbooking.db', 'deploy/server.pem']) assert.ok(res.out.includes(f + '  forbidden_file'), f);
  assert.match(res.out, /notes\/setup\.txt:1 {2}env_secret:OPERATOR_KOMPAS_PASSWORD/);
  assert.ok(!res.out.includes(pw), 'parol chiqishga tushmaydi');
  for (const f of ['.env.example', 'deploy/setup.sh', 'test/a.test.js']) assert.ok(!res.out.includes(f), f + ' — o\'rinbosar yoki soxta qiymat');
});

test('secret-scan: history mode finds a key that was committed and later deleted', t => {
  const r = repo(t);
  const key = 'ghp_' + rand(36);
  r.write('a.js', 'const t = "' + key + '";\n');
  r.g('add', '.'); r.g('commit', '-qm', 'one');
  r.write('a.js', 'const t = process.env.GH_TOKEN;\n');
  r.g('add', '.'); r.g('commit', '-qm', 'two');
  assert.equal(r.scan().code, 0, 'joriy fayllar toza');
  const res = r.scan('--history');
  assert.equal(res.code, 1);
  assert.match(res.out, /a\.js:1 @blob [0-9a-f]{10} {2}github_token/);
  assert.ok(!res.out.includes(key));
});

test('secret-scan: a clean repository passes', t => {
  const r = repo(t);
  r.write('index.js', "const key = process.env.ANTHROPIC_API_KEY || '';\n");
  r.g('add', '.');
  assert.equal(r.scan('--staged').code, 0);
  assert.equal(r.scan().code, 0);
});
