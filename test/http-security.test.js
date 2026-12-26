'use strict';

// Haqiqiy HTTP server (server/server.js) bo'yicha ruxsatlar va sir oqishi testi.
// Server loyihaning VAQTINCHALIK NUSXASIDA ishga tushadi: haqiqiy .env o'qilmaydi, faqat SOXTA kalitlar bor;
// operatorlarga, Telegram'ga va Markaziy bankka so'rov ketmaydi (prefetch, yangilash, agentlar, kurs o'chiq).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
// Soxta qiymatlar — hech qachon haqiqiy kalit emas
const FAKE = {
  ANTHROPIC_API_KEY: 'sk-ant-api03-FAKEFAKEFAKE-test-only-0000000000',
  AGENT_LLM_API_KEY: 'sk-ant-api03-FAKEAGENT-test-only-111111111',
  ADMIN_PASSWORD: 'Fake-Admin-Pass-2026-test',
  GEMINI_API_KEY: 'fake-gemini-key-test-only-222222',
  VOICE_AGENT_TOKEN: 'fake-voice-worker-token-0123456789abcdef',
  OPERATOR_KOMPAS_LOGIN: 'fake-kompas-login-zz',
  OPERATOR_KOMPAS_PASSWORD: 'Fake-Kompas-Pw-zz-987',
  OPERATOR_SECRET_KEY_DECOY: 'decoy-operator-secret-0f0f0f0f0f'
};

function copyProject(dir) {
  for (const d of ['server', 'js', 'css']) fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true });
  for (const f of fs.readdirSync(ROOT)) if (/\.html$/.test(f)) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, '.env'), Object.entries(FAKE).map(([k, v]) => k + '=' + v).join('\n') + '\n');
  // Ommaga chiqmasligi kerak bo'lgan "ichki" fayllar (soxta)
  fs.mkdirSync(path.join(dir, 'data', 'backups'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'operator-secret.key'), FAKE.OPERATOR_SECRET_KEY_DECOY);
  fs.writeFileSync(path.join(dir, 'data', 'backups', 'tezbooking-2026-12-01.db'), 'decoy');
  fs.mkdirSync(path.join(dir, 'deploy'));
  fs.writeFileSync(path.join(dir, 'deploy', 'setup.sh'), 'ADMIN_PASSWORD=' + FAKE.ADMIN_PASSWORD);
  fs.mkdirSync(path.join(dir, 'test'));
  fs.writeFileSync(path.join(dir, 'test', 'x.test.js'), '// decoy');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, '.git', 'config'), '[core]');
  fs.writeFileSync(path.join(dir, 'README.md'), 'decoy');
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, 'js', 'backup.zip'), 'decoy');
}

async function startServer(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-http-sec-'));
  copyProject(dir);
  const port = 41000 + Math.floor(Math.random() * 8000);
  const env = {
    PATH: process.env.PATH || '', SystemRoot: process.env.SystemRoot || '', TEMP: os.tmpdir(), TMP: os.tmpdir(),
    PORT: String(port), ADMIN_PORT: String(port + 1),
    PAYWALL: '1', PAYMENT_MODE: 'manual', AGENCY_SELF_REGISTER: '1',
    LIVE_PREFETCH: '0', LIVE_REFRESH_MS: '0', AGENT_LIVE_WORKERS: '0', FX_FETCH: '0', TOPIC_GUARD: 'off'
  };
  const child = spawn(process.execPath, [path.join(dir, 'server', 'server.js')], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  t.after(async () => {
    child.kill();
    await new Promise(r => (child.exitCode !== null ? r() : child.once('exit', r)));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(base + '/api/health'); if (r.ok) break; } catch (e) { /* hali ishga tushmagan */ }
    if (child.exitCode !== null) throw new Error('server to\'xtadi: ' + out.slice(-400));
    await new Promise(r => setTimeout(r, 150));
  }
  return { base, admin: 'http://127.0.0.1:' + (port + 1), output: () => out };
}

const noSecrets = (text, where) => {
  for (const [name, value] of Object.entries(FAKE)) assert.ok(!text.includes(value), where + ': ' + name + ' chiqmasligi kerak');
};
async function get(url, cookie) {
  const r = await fetch(url, { headers: cookie ? { Cookie: cookie } : {}, redirect: 'manual' });
  return { status: r.status, text: await r.text(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}
async function post(url, body, cookie) {
  const origin = new URL(url).origin;
  const r = await fetch(url, { method: 'POST', redirect: 'manual',
    headers: Object.assign({ 'Content-Type': 'application/json', Origin: origin }, cookie ? { Cookie: cookie } : {}), body: JSON.stringify(body) });
  return { status: r.status, text: await r.text(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}

test('http: internal files, secrets and permissions over the real server', async t => {
  const s = await startServer(t);

  await t.test('internal files are never served', async () => {
    const paths = ['/.env', '/.env.example', '/data/operator-secret.key', '/data/tezbooking.db', '/data/backups/tezbooking-2026-12-01.db',
      '/server/server.js', '/server/live/credentials.js', '/deploy/setup.sh', '/test/x.test.js', '/.git/config', '/README.md',
      '/package.json', '/js/backup.zip', '/js/../.env', '/js/%2e%2e/.env', '/%2e%2e/.env', '/css/..%2f..%2fserver/server.js', '/js/..%5c.env'];
    for (const p of paths) {
      const r = await get(s.base + p);
      assert.notEqual(r.status, 200, p + ' ochilmasligi kerak');
      noSecrets(r.text, p);
    }
  });

  await t.test('public pages, scripts and open APIs carry no server secrets', async () => {
    const files = ['/', '/index.html', '/landing.html', '/kabinet.html', '/admin']
      .concat(fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js') && f !== 'admin.js').map(f => '/js/' + f))
      .concat(fs.readdirSync(path.join(ROOT, 'css')).filter(f => f.endsWith('.css')).map(f => '/css/' + f));
    for (const p of files) {
      const r = await get(s.base + p);
      assert.equal(r.status, 200, p);
      noSecrets(r.text, p);
    }
    for (const p of ['/api/health', '/api/live/status', '/api/tariffs', '/api/agency/me']) noSecrets((await get(s.base + p)).text, p);
    const health = JSON.parse((await get(s.base + '/api/health')).text);
    assert.equal(health.hasKey, true, 'kalit borligi faqat true/false bilan');
  });

  let agencyCookie = '';
  await t.test('price API checks session and active tariff on the server', async () => {
    for (const kind of ['tours', 'hotels', 'flights']) {
      const r = await get(s.base + '/api/live/' + kind + '?country=tr&date=2026-12-20&nights=7&adults=2');
      assert.equal(r.status, 401, kind + ': kirmagan — 401');
      assert.match(r.text, /login_required/);
    }
    // Soxta cookie ham ochmaydi
    assert.equal((await get(s.base + '/api/live/tours?country=tr', 'tb_agency=' + 'a'.repeat(64))).status, 401);
    const reg = await post(s.base + '/api/agency/register', { name: 'Test Firma', login: 'httpsec', password: 'Parol2026xQ', phone: '+998901112233', markup: 10 });
    assert.equal(reg.status, 201, reg.text);
    agencyCookie = reg.cookie;
    assert.ok(agencyCookie, 'sessiya cookie');
    const paid = await get(s.base + '/api/live/tours?country=tr&date=2026-12-20&nights=7&adults=2', agencyCookie);
    assert.equal(paid.status, 402, 'tarifsiz firma narx ololmaydi');
    assert.match(paid.text, /subscription_required/);
  });

  await t.test('admin API: closed on the site port, requires the admin session on the admin port', async () => {
    for (const p of ['/api/admin/agencies', '/api/admin/live-searches', '/api/admin/bookings', '/js/admin.js', '/owner'])
      assert.equal((await get(s.base + p, agencyCookie)).status, 404, 'sayt portida ' + p);
    for (const p of ['/api/admin/agencies', '/api/admin/live-searches', '/api/admin/payments', '/api/admin/security', '/api/admin/bookings', '/api/admin/agents/tasks']) {
      assert.equal((await get(s.admin + p)).status, 401, 'kirmagan: ' + p);
      assert.equal((await get(s.admin + p, agencyCookie)).status, 401, 'firma cookie bilan: ' + p);
    }
    assert.equal((await post(s.admin + '/api/admin/agencies', { name: 'X', login: 'xx' })).status, 401, 'POST kirmagan');
    assert.equal((await post(s.admin + '/api/admin/login', { password: 'wrong-password-123' })).status, 401);
    const ok = await post(s.admin + '/api/admin/login', { password: FAKE.ADMIN_PASSWORD });
    assert.equal(ok.status, 200);
    const list = await get(s.admin + '/api/admin/agencies', ok.cookie);
    assert.equal(list.status, 200);
    noSecrets(list.text, 'admin agencies');
    assert.ok(!/pass_hash|"secret"/.test(list.text), 'parol xeshi yoki shifrlangan parol javobda yo\'q');
    noSecrets((await get(s.admin + '/api/admin/operators', ok.cookie)).text, 'admin operators');
  });

  await t.test('voice agent: page and API open only next to the owner panel; microphone and Google only on that page', async () => {
    assert.equal((await get(s.base + '/voice')).status, 404, 'admin alohida portda — sayt portida yopiq');
    const page = await fetch(s.admin + '/voice');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('permissions-policy'), /microphone=\(self\)/);
    assert.match(page.headers.get('content-security-policy'), /connect-src 'self' wss:\/\/generativelanguage\.googleapis\.com;/);
    noSecrets(await page.text(), 'voice');
    const panel = await fetch(s.admin + '/');
    assert.match(panel.headers.get('permissions-policy'), /microphone=\(\)/);
    assert.ok(!panel.headers.get('content-security-policy').includes('generativelanguage'));
    for (const f of ['/js/voice.js', '/js/voice-live.js', '/js/voice-audio.js', '/js/voice-mic.js', '/js/voice-out.js', '/css/voice.css']) assert.equal((await get(s.admin + f)).status, 200, f);

    // Sayt: mikrofon faqat bosh sahifada (js/voice-owner.js); firma yordamchisining API'si — faqat kirgan firmaga
    const home = await fetch(s.base + '/');
    assert.match(home.headers.get('permissions-policy'), /microphone=\(self\)/);
    assert.match(home.headers.get('content-security-policy'), /connect-src 'self' wss:\/\/generativelanguage\.googleapis\.com;/);
    assert.match((await fetch(s.base + '/admin')).headers.get('permissions-policy'), /microphone=\(\)/);
    assert.equal((await get(s.base + '/api/agency/voice/config')).status, 401);
    assert.equal((await get(s.base + '/api/agency/voice/config', agencyCookie)).status, 402, 'tarifsiz firma yordamchini ishlata olmaydi');

    assert.equal((await get(s.admin + '/api/admin/voice/config')).status, 401);
    assert.equal((await get(s.admin + '/api/admin/voice/config', agencyCookie)).status, 401, 'firma cookie bilan ham');
    assert.equal((await get(s.base + '/api/admin/voice/config')).status, 404, 'sayt portida yopiq');
    const { cookie } = await post(s.admin + '/api/admin/login', { password: FAKE.ADMIN_PASSWORD });
    const cfg = await get(s.admin + '/api/admin/voice/config', cookie);
    assert.equal(cfg.status, 200, cfg.text);
    assert.equal(JSON.parse(cfg.text).ready, true);
    noSecrets(cfg.text, 'voice config');

    const worker = (token) => fetch(s.base + '/api/voice/lead', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ source: 'telegram', text: 'Salom, Dubayga 2 kishi' }) });
    assert.equal((await worker('x'.repeat(40))).status, 401);
    assert.equal((await worker(FAKE.VOICE_AGENT_TOKEN)).status, 201);
    assert.match((await get(s.admin + '/api/admin/voice/leads', cookie)).text, /Dubayga 2 kishi/);

    // Telefon dasturi (AVA) forma yuboradi; admin yo'lida forma qabul qilinmaydi (boshqa saytdagi forma sessiyadan foydalanmasin)
    const form = (url, headers) => fetch(url, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, headers), body: 'call_id=1.2&caller_number=%2B998901234567&campaign_id=' });
    assert.equal((await form(s.base + '/api/voice/call', { Authorization: 'Bearer ' + 'x'.repeat(40) })).status, 401);
    const opened = await form(s.base + '/api/voice/call', { Authorization: 'Bearer ' + FAKE.VOICE_AGENT_TOKEN });
    assert.equal(opened.status, 200);
    const openedText = await opened.text();
    assert.match(JSON.parse(openedText).instructions, /hangup_call/);
    noSecrets(openedText, 'ava call');
    assert.equal((await form(s.admin + '/api/admin/voice/call', { Cookie: cookie })).status, 400);
    const csv = await get(s.admin + '/api/admin/voice/leads?format=csv', cookie);
    assert.match(csv.text, /^name,phone_number,agent/);
    assert.equal((await get(s.admin + '/api/admin/voice/leads?format=csv')).status, 401);
  });

  await t.test('owner API is closed without its own session', async () => {
    for (const p of ['/api/owner/tasks', '/api/owner/websites', '/api/owner/overview'])
      assert.notEqual((await get(s.base + p, agencyCookie)).status, 200, p);
  });

  noSecrets(s.output(), 'server konsol logi');
});
