'use strict';
// Agent-ko'prik (2026-12-17): agentlik brauzeri (kengaytma) orqali operatorga so'rov yuborish transporti.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgentBridge } = require('../server/agent-bridge');

const pairUp = (b, agencyId = 'A1') => { const { code } = b.issueCode(agencyId); return b.pair(code).token; };

test('bog\'lash: kod bilan token olinadi; yaroqsiz/eskirgan kod — null', () => {
  let t = 1000;
  const b = createAgentBridge({ now: () => t, codeTtlMs: 5000 });
  const { code } = b.issueCode('A1');
  assert.equal(b.pair('000000'), null, 'yaroqsiz kod');
  const paired = b.pair(code);
  assert.equal(paired.agencyId, 'A1');
  assert.match(paired.token, /^[0-9a-f]{64}$/);
  assert.equal(b.pair(code), null, 'kod bir marta ishlaydi');
  // eskirgan kod
  const { code: c2 } = b.issueCode('A1');
  t += 6000;
  assert.equal(b.pair(c2), null, 'muddati o\'tgan kod');
  b.stop();
});

test('ulanish holati: claim qilgandan keyin connected=true, muddatdan keyin false', async () => {
  let t = 1000;
  const b = createAgentBridge({ now: () => t, connectedMs: 10000, pollMs: 20 });
  const token = pairUp(b);
  assert.equal(b.connected('A1'), false, 'hali so\'rov olinmadi');
  await b.claim(token);                       // bo'sh navbat — pollMs dan keyin [] qaytadi, lekin lastSeen yangilanadi
  assert.equal(b.connected('A1'), true);
  t += 11000;
  assert.equal(b.connected('A1'), false, 'oxirgi ko\'rinishdan keyin muddat o\'tdi');
  b.stop();
});

test('remoteFetch: ulanmagan bo\'lsa — agent_offline', async () => {
  const b = createAgentBridge();
  pairUp(b);                                   // token bor, lekin hali claim qilinmagan (ulanmagan)
  await assert.rejects(() => b.remoteFetch('A1', { url: 'https://op/x' }), e => e.code === 'agent_offline');
  b.stop();
});

test('to\'liq aylanish: remoteFetch → claim → deliver → javob qaytadi (sessiya cookie bilan, parolsiz)', async () => {
  const b = createAgentBridge({ pollMs: 50, jobTimeoutMs: 2000 });
  const token = pairUp(b);
  await b.claim(token);                         // ulandi
  const fetchP = b.remoteFetch('A1', { url: 'https://op/search?p=1' });
  const jobs = await b.claim(token);            // kengaytma vazifani oldi
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, 'https://op/search?p=1');
  assert.equal(jobs[0].method, 'GET');
  assert.equal(b.deliver(token, jobs[0].id, { status: 200, body: '<table>ok</table>' }), true);
  const res = await fetchP;
  assert.equal(res.status, 200);
  assert.match(res.body, /ok/);
  b.stop();
});

test('long-poll: bo\'sh claim kutadi, remoteFetch darhol uyg\'otadi', async () => {
  const b = createAgentBridge({ pollMs: 5000, jobTimeoutMs: 2000 });
  const token = pairUp(b);
  await b.claim(token);
  const claimP = b.claim(token);                // vazifa yo'q — kutadi
  const t0 = Date.now();
  const fetchP = b.remoteFetch('A1', { url: 'https://op/y' });
  const jobs = await claimP;                    // darhol uyg'onishi kerak (pollMs=5s kutmasdan)
  assert.ok(Date.now() - t0 < 1000, 'darhol uyg\'ondi');
  assert.equal(jobs.length, 1);
  b.deliver(token, jobs[0].id, { status: 200, body: 'z' });
  assert.equal((await fetchP).body, 'z');
  b.stop();
});

test('vaqt tugadi: kengaytma javob bermasa — agent_timeout', async () => {
  const b = createAgentBridge({ pollMs: 50, jobTimeoutMs: 80 });
  const token = pairUp(b);
  await b.claim(token);
  const fetchP = b.remoteFetch('A1', { url: 'https://op/slow' });
  await b.claim(token);                         // vazifa olindi, lekin deliver qilinmaydi
  await assert.rejects(() => fetchP, e => e.code === 'agent_timeout');
  b.stop();
});

test('kengaytma xato qaytarsa — agent_error', async () => {
  const b = createAgentBridge({ pollMs: 50, jobTimeoutMs: 2000 });
  const token = pairUp(b);
  await b.claim(token);
  const fetchP = b.remoteFetch('A1', { url: 'https://op/err' });
  const jobs = await b.claim(token);
  b.deliver(token, jobs[0].id, { error: 'network' });
  await assert.rejects(() => fetchP, e => e.code === 'agent_error');
  b.stop();
});

test('navbat to\'lsa — agent_busy; unpair qilsa — ulanish uziladi', async () => {
  const b = createAgentBridge({ pollMs: 50, jobTimeoutMs: 5000, maxQueue: 2 });
  const token = pairUp(b);
  await b.claim(token);
  const a = b.remoteFetch('A1', { url: 'u1' }); a.catch(() => {});
  const c = b.remoteFetch('A1', { url: 'u2' }); c.catch(() => {});
  await assert.rejects(() => b.remoteFetch('A1', { url: 'u3' }), e => e.code === 'agent_busy');
  assert.equal(b.unpair(token), true);
  assert.equal(b.connected('A1'), false);
  assert.equal(b.agencyOfToken(token), null);
  b.stop();
});

test('bir vaqtda ikki vazifa: ikkalasi mustaqil hal bo\'ladi', async () => {
  const b = createAgentBridge({ pollMs: 50, jobTimeoutMs: 2000 });
  const token = pairUp(b);
  await b.claim(token);
  const p1 = b.remoteFetch('A1', { url: 'a' });
  const p2 = b.remoteFetch('A1', { url: 'b' });
  const jobs = await b.claim(token);
  assert.equal(jobs.length, 2);
  const byUrl = Object.fromEntries(jobs.map(j => [j.url, j.id]));
  b.deliver(token, byUrl.b, { status: 200, body: 'B' });
  b.deliver(token, byUrl.a, { status: 200, body: 'A' });
  assert.equal((await p1).body, 'A');
  assert.equal((await p2).body, 'B');
  b.stop();
});

test('qayta-kirish (relogin) holati: kengaytma belgisi status\'da ko\'rinadi va muvaffaqiyatda tozalanadi', async () => {
  const b = createAgentBridge({ pollMs: 50, jobTimeoutMs: 2000 });
  const token = pairUp(b);
  await b.claim(token);
  // 1) login/CAPTCHA sahifasi — relogin:true bilan keladi
  const p1 = b.remoteFetch('A1', { url: 'https://kompas.example/search_tour' });
  let jobs = await b.claim(token);
  b.deliver(token, jobs[0].id, { status: 200, body: '<form id="loginForm">', relogin: true });
  await p1;
  let st = b.status('A1');
  assert.equal(st.relogin.length, 1);
  assert.equal(st.relogin[0].origin, 'https://kompas.example');
  assert.equal(st.relogin[0].host, 'kompas.example');

  // 2) o'sha operator keyin muvaffaqiyatli javob berdi — belgi olib tashlanadi
  const p2 = b.remoteFetch('A1', { url: 'https://kompas.example/search_tour' });
  jobs = await b.claim(token);
  b.deliver(token, jobs[0].id, { status: 200, body: '<html>paket</html>' });
  await p2;
  assert.equal(b.status('A1').relogin.length, 0, 'muvaffaqiyatda tozalandi');

  // 3) tab yo'q — 'relogin_needed' xatosi ham belgi qo'yadi (va job reject bo'ladi)
  const p3 = b.remoteFetch('A1', { url: 'https://pegas.example/x' });
  jobs = await b.claim(token);
  b.deliver(token, jobs[0].id, { error: 'relogin_needed' });
  await assert.rejects(() => p3, /agent error/);
  st = b.status('A1');
  assert.equal(st.relogin.length, 1);
  assert.equal(st.relogin[0].host, 'pegas.example');
  b.stop();
});

test('tokenlar doimiy saqlanadi: restartdan keyin (yangi bridge, o\'sha store) qayta ulashsiz ishlaydi', async () => {
  // Oddiy xotira-store (DB o'rnida)
  const rows = new Map();
  const store = {
    loadTokens: () => [...rows.entries()].map(([token, agencyId]) => ({ token, agencyId })),
    saveToken: (token, agencyId) => rows.set(token, agencyId),
    deleteToken: (token) => rows.delete(token)
  };
  const b1 = createAgentBridge({ pollMs: 20, store });
  const token = b1.pair(b1.issueCode('A1').code).token;
  assert.strictEqual(b1.agencyOfToken(token), 'A1');
  assert.strictEqual(rows.size, 1, 'token store\'ga yozildi');
  b1.stop();

  // "Restart" — yangi bridge, o'sha store. Token qayta ulashsiz amal qilishi kerak.
  const b2 = createAgentBridge({ pollMs: 20, store });
  assert.strictEqual(b2.agencyOfToken(token), 'A1', 'token restartdan keyin ham amal qiladi');
  // Kengaytma shu token bilan poll qilsa — ulanadi (lastSeen yangilanadi)
  await b2.claim(token);
  assert.strictEqual(b2.connected('A1'), true, 'poll qilgach qayta ulandi');
  // Uzish — store'dan ham o'chadi
  b2.unpair(token);
  assert.strictEqual(rows.size, 0, 'uzilganda store\'dan o\'chdi');
  b2.stop();
});
