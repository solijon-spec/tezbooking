/*
 * TezBooking Agent — background service worker.
 *
 * Vazifasi: TezBooking serveridan qidiruv vazifalarini (long-poll) olib, HAR BIRINI firmaning O'Z ochiq, login qilingan
 * operator oynasida (tab) bajaradi va natijani qaytaradi. So'rov firmaning o'z brauzeri, o'z cookie va o'z IP'si bilan ketadi.
 *
 * MUHIM (xavfsizlik — o'zgartirilmaydi):
 *   - CAPTCHA'ni HECH QACHON o'zi yechmaydi va aylanib o'tmaydi. Login/CAPTCHA chiqsa — odamdan o'z brauzerida qayta
 *     kirishini so'raydi (bildirishnoma + belgi), vazifani 'relogin_needed' bilan qaytaradi.
 *   - Faqat firma ulagan operator domenlariga (server bergan origins allowlist) so'rov yuboradi. Boshqa saytga yo'q.
 *   - Operator paroli bu yerda saqlanmaydi va yuborilmaydi — brauzer allaqachon login qilingan (cookie brauzerda).
 *   - So'rov faqat haqiqiy qidiruv kelganda bajariladi. Bo'sh paytda operatorlarga hech narsa yuborilmaydi.
 */
'use strict';

const DEFAULTS = { pollErrorBackoffMs: 5000 };
let running = false;
let failStreak = 0;

// ---------- Faoliyat jurnali (popup'da ko'rsatish + tashxis) ----------
let activity = [];
let activityLoaded = false;
async function loadActivity() {
  if (activityLoaded) return;
  try { const s = await chrome.storage.local.get(['activity']); if (Array.isArray(s.activity)) activity = s.activity; } catch (e) {}
  activityLoaded = true;
}
function logAct(msg) {
  const line = new Date().toLocaleTimeString() + '  ' + msg;
  activity.push(line);
  if (activity.length > 40) activity.shift();
  try { chrome.storage.local.set({ activity: activity.slice(-40) }); } catch (e) {}   // SW uxlasa ham o'chmasin
  try { console.log('[TezAgent]', msg); } catch (e) {}
}

// ---------- Holat (chrome.storage.local) ----------
async function getState() {
  const s = await chrome.storage.local.get(['base', 'token', 'origins', 'relogin']);
  return { base: s.base || '', token: s.token || '', origins: Array.isArray(s.origins) ? s.origins : [], relogin: s.relogin || {} };
}
async function setState(patch) { await chrome.storage.local.set(patch); }

// ---------- Server bilan aloqa ----------
async function api(base, pathname, body) {
  const r = await fetch(base.replace(/\/+$/, '') + pathname, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error('server ' + r.status);
  return r.json();
}

// ---------- Belgi + bildirishnoma (odamga qayta kiring deyish) ----------
function setBadge(n) {
  try {
    chrome.action.setBadgeText({ text: n ? String(n) : '' });
    chrome.action.setBadgeBackgroundColor({ color: '#B45309' });
  } catch (e) {}
}
async function flagRelogin(origin, host) {
  const { relogin } = await getState();
  if (!relogin[origin]) {
    relogin[origin] = { at: Date.now(), host };
    await setState({ relogin });
    try {
      chrome.notifications.create('relogin:' + origin, {
        type: 'basic', iconUrl: 'icon128.png', title: 'TezBooking — qayta kiring',
        message: host + ' operatoriga brauzerda qayta kiring (login yoki CAPTCHA kerak). Dastur buni o\'zi qilmaydi.'
      });
    } catch (e) {}
  }
  setBadge(Object.keys((await getState()).relogin).length);
}
async function clearRelogin(origin) {
  const { relogin } = await getState();
  if (relogin[origin]) { delete relogin[origin]; await setState({ relogin }); }
  setBadge(Object.keys((await getState()).relogin).length);
}

// ---------- Login / CAPTCHA belgisini matndan aniqlash (yechmaydi — faqat aniqlaydi) ----------
// Qaytaradi: qaysi belgi topilgani (tashxis uchun) yoki null. SAMO uchun ishonchli: logon_key / samo_action=logon / loginform.
function blockReason(body) {
  if (!body) return null;
  const s = body.slice(0, 40000).toLowerCase();
  const pats = [
    ['logon_key', 'name="logon_key"'], ['samo_logon', 'samo_action=logon'], ['loginform', 'id="loginform"'],
    ['cf_challenge', 'cf-challenge'], ['just_a_moment', 'just a moment...'],
    ['hcaptcha', 'hcaptcha'], ['recaptcha', 'g-recaptcha'], ['recaptcha2', 'recaptcha']
    // Yalang'och "captcha" so'zi olib tashlandi (2026-12-23): operator sahifasidagi skript/yorliq nomida uchrasa, kirilgan
    // kabinet ham "qayta kiring" deb belgilanardi. Server tahlilchisi (agent-bridge.js) bilan bir xil belgilar.
  ];
  for (const [name, pat] of pats) if (s.includes(pat)) return name;
  return null;
}
function looksBlocked(body) { return !!blockReason(body); }

// ---------- Ochiq operator oynasida (tab) bitta fetch ----------
// Sahifa konteksti (ISOLATED world): firmaning cookie'si, to'g'ri Origin/Referer, o'z sessiyasi bilan ketadi.
async function tabFor(origin) {
  const tabs = await chrome.tabs.query({ url: origin + '/*' });
  // Faol, yuklangan oynani afzal ko'ramiz
  return tabs.find(t => t.status === 'complete' && !t.discarded) || tabs[0] || null;
}
// Ochiq oyna yo'q bo'lsa — operator domenini O'ZIMIZ fon (background) oynasida ochamiz.
// Login cookie brauzerda saqlangan bo'lsa — oyna login holatida ochiladi va fetch ishlaydi.
// Agar login/CAPTCHA chiqsa — looksBlocked uni tutadi, odamdan qayta kirish so'raladi (biz yechmaymiz).
// Yangi hisob OCHMAYMIZ, CAPTCHA'ni aylanib o'tMAYMIZ — faqat firmaning o'z brauzeri, o'z cookie, o'z IP.
async function openTabFor(origin) {
  let tab;
  try { tab = await chrome.tabs.create({ url: origin + '/', active: false }); } catch (e) { return null; }
  const deadline = Date.now() + 20000;
  for (;;) {
    let t; try { t = await chrome.tabs.get(tab.id); } catch (e) { return null; }
    if (t.status === 'complete') return t;
    if (Date.now() > deadline) return t;        // vaqt tugasa — baribir urinib ko'ramiz
    await new Promise(r => setTimeout(r, 500));
  }
}
function inPageFetch(url, method, body, headers) {
  // Bu funksiya OPERATOR SAHIFASIDA bajariladi (chrome.scripting). Faqat xavfsiz sarlavhalar.
  const safe = {};
  const allow = ['accept', 'content-type', 'x-requested-with'];
  Object.keys(headers || {}).forEach(k => { if (allow.includes(k.toLowerCase())) safe[k] = headers[k]; });
  return fetch(url, { method: method || 'GET', headers: safe, body: body || undefined, credentials: 'include', redirect: 'follow' })
    .then(r => r.text().then(t => ({ status: r.status, body: t, url: r.url })))
    .catch(e => ({ status: 0, body: '', error: String(e && e.message || e) }));
}

async function runJob(state, job) {
  let origin;
  try { origin = new URL(job.url).origin; } catch (e) { logAct('job: bad_url'); return { error: 'bad_url' }; }
  // Xavfsizlik: faqat ruxsat etilgan operator domenlari
  if (!state.origins.includes(origin)) { logAct('job: ruxsat yo\'q ' + origin); return { error: 'origin_not_allowed' }; }

  const host = origin.replace(/^https?:\/\//, '');
  let tab = await tabFor(origin);
  if (!tab) { logAct(host + ': oyna ochyapman'); tab = await openTabFor(origin); }   // oyna ochiq emas — o'zimiz fon oynasini ochamiz
  else logAct(host + ': oyna bor');
  if (!tab) { logAct(host + ': oyna ochib bo\'lmadi'); await flagRelogin(origin, host); return { error: 'relogin_needed' }; }

  let res;
  try {
    const out = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, world: 'ISOLATED', func: inPageFetch,
      args: [job.url, job.method || 'GET', job.body || null, job.headers || {}]
    });
    res = out && out[0] && out[0].result;
  } catch (e) {
    logAct(host + ': sahifaga kirib bo\'lmadi (' + String(e && e.message || e).slice(0, 40) + ')');
    await flagRelogin(origin, host);           // sahifaga kira olmadik (boshqa saytga o'tgan/yopilgan)
    return { error: 'relogin_needed' };
  }
  if (!res || res.error) { logAct(host + ': fetch xato (' + (res && res.error || 'natija yo\'q') + ')'); return { error: 'fetch_failed' }; }

  const reason = blockReason(res.body);
  if (reason) {               // login/CAPTCHA sahifasi — odam yechsin, biz emas
    logAct(host + ': login/CAPTCHA kerak (javob ' + res.status + ', "' + reason + '", ' + (res.body ? res.body.length : 0) + ' bayt)');
    await flagRelogin(origin, host);
    return { status: res.status || 200, body: res.body, relogin: true };   // tanani baribir qaytaramiz (server tahlilchisi hal qiladi) + panelга belgi
  }
  logAct(host + ': OK javob ' + res.status + ' (' + (res.body ? res.body.length : 0) + ' bayt)');
  await clearRelogin(origin);                  // ishladi — qayta-kirish belgisini olib tashlaymiz
  return { status: res.status || 200, body: res.body };
}

// ---------- Asosiy long-poll sikli ----------
async function loop() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const state = await getState();
      if (!state.base || !state.token) break;           // ulanmagan — to'xtaymiz
      let data;
      try { data = await api(state.base, '/api/agent/jobs', { token: state.token }); }
      catch (e) {
        if (/server 401/.test(e.message)) { logAct('token yaroqsiz — uzildi'); await setState({ token: '' }); break; }   // token yaroqsiz
        // Qaysi manzilga ulanib bo'lmagani ham yoziladi: "Failed to fetch" — tarmoq/HTTPS darajasidagi xato (server o'chiq,
        // qayta ishga tushyapti, manzil xato yoki sertifikat). Ketma-ket xatoda kutish 5 s dan 60 s gacha oshadi.
        failStreak += 1;
        let host = state.base; try { host = new URL(state.base).host; } catch (x) {}
        const net = /failed to fetch|networkerror|load failed/i.test(e.message);
        logAct('server xato (' + host + '): ' + (net ? 'serverga ulanib bo\'lmadi' : String(e.message).slice(0, 40)) + (failStreak > 1 ? ' ×' + failStreak : ''));
        await new Promise(r => setTimeout(r, Math.min(60000, DEFAULTS.pollErrorBackoffMs * Math.min(12, failStreak))));
        continue;
      }
      if (failStreak) { logAct('server bilan aloqa tiklandi'); failStreak = 0; }
      const jobs = (data && data.jobs) || [];
      if (jobs.length) logAct('== ' + jobs.length + ' ta vazifa keldi ==');
      // Vazifalarni BIR VAQTDA (parallel) bajaramiz: har operator oynasi birdan ochiladi, ketma-ket emas.
      // Ketma-ket bo'lsa 9 ta operator x ~15s = 90s+ bo'lib, oxirgilari server chegarasidan (75s) oshib "vaqt tugadi" bo'lardi.
      await Promise.all(jobs.map(async (job) => {
        const result = await runJob(state, job);
        try { await api(state.base, '/api/agent/result', { token: state.token, id: job.id, result }); } catch (e) {}
      }));
    }
  } finally { running = false; }
}

// Ulangach: allowlist (origins) ni serverdan yangilaymiz
async function refreshConfig() {
  const { base, token } = await getState();
  if (!base || !token) return;
  try { const c = await api(base, '/api/agent/config', { token }); await setState({ origins: (c && c.origins) || [] }); } catch (e) {}
}

// ---------- Popup bilan xabarlashish ----------
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    if (msg && msg.type === 'pair') {
      const base = String(msg.base || '').trim();
      try {
        const r = await api(base, '/api/agent/pair', { code: String(msg.code || '').replace(/\D/g, '').slice(0, 6) });
        await setState({ base, token: r.token });
        await refreshConfig();
        boot();
        reply({ ok: true, agencyId: r.agencyId });
      } catch (e) { reply({ ok: false, error: /server 400/.test(e.message) ? 'bad_code' : 'server' }); }
    } else if (msg && msg.type === 'status') {
      await loadActivity();
      const st = await getState();
      reply({ connected: !!st.token, base: st.base, origins: st.origins, relogin: st.relogin, running, activity: activity.slice(-30) });
    } else if (msg && msg.type === 'refresh') { await refreshConfig(); reply({ ok: true }); boot(); }
    else if (msg && msg.type === 'unpair') { await setState({ token: '', relogin: {} }); setBadge(0); reply({ ok: true }); }
    else reply({ ok: false });
  })();
  return true;   // async reply
});

// ---------- SW'ni uyg'oq saqlash (MV3: ~30s bo'sh tursa uxlaydi) ----------
// Ulangan bo'lsak — har 20s da yengil chrome API chaqiruvi SW'ning "bo'sh" taymerini nolga qaytaradi va siklni
// qayta yoqadi. Shunda qidiruv kelganda long-poll uyg'oq turadi va operatorga so'rov DARHOL ketadi
// (SW uxlab qolsa, so'rov navbatda qolib "vaqt tugadi" bo'lardi). Xavfsizlikka aloqasi yo'q — faqat SW'ni tetik tutadi.
let keepAliveTimer = null;
function keepAlive() {
  if (keepAliveTimer) return;
  keepAliveTimer = setInterval(() => {
    try { chrome.runtime.getPlatformInfo(() => {}); } catch (e) {}   // idle taymerni nolga qaytaradi
    loop();                                                          // sikl to'xtagan bo'lsa — qayta yoqamiz
  }, 20000);
}

// ---------- Ishga tushirish / uyg'otish ----------
function boot() { keepAlive(); loop(); }
chrome.runtime.onStartup.addListener(boot);
chrome.runtime.onInstalled.addListener(boot);
chrome.alarms.create('poll', { periodInMinutes: 1 });   // SW butunlay o'chib qolsa — zaxira uyg'otgich
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'poll') boot(); });
boot();
