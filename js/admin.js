/*
 * TezBooking — admin panel (admin.html).
 *
 * Bo'limlar:  Umumiy | Tur firmalar | To'lovlar | Tariflar | Bronlar | Agentlar   (manzil: /admin#agencies va h.k.)
 *  - Agentlar:     Main Agent'ga topshiriq (oddiy matn yoki aniq parametrlar), vazifalar va natijalar, to'xtatish,
 *                  operatorlarni yoqish/o'chirish, navbat sozlamalari, ogohlantirishlar, ishchilar jurnali (/api/admin/agents)
 *  - Tur firmalar: yangi firma (login + parol), parolni yangilash, bloklash, tarifni qo'lda berish
 *  - To'lovlar:    kutilayotgan to'lovlarni tasdiqlash yoki bekor qilish
 *  - Tariflar:     3 / 6 / 12 oylik narxlar
 *  - Bronlar:      barcha bronlar, qaysi firma qilgani, bekor qilish / tiklash, tarix, CSV
 * Server API'si: server/admin.js, server/accounts.js
 */
(function () {
  'use strict';

  const root = document.getElementById('admin');
  const PRODUCT = { tour: 'Tur', hotel: 'Mehmonxona', flight: 'Aviachipta' };
  const EVENT = { created: 'Bron so\'rovi', cancelled: 'Bekor qilindi', restored: 'Qayta tiklandi', confirmed: 'Operator tasdiqladi' };
  const BY = { admin: 'admin', site: 'sayt', import: 'brauzerdan ko\'chirildi' };
  const PROVIDER = { demo: 'Demo', manual: 'Qo\'lda (bank / naqd)', payme: 'Payme', click: 'Click' };
  const PAY_STATUS = { pending: ['wait', 'Kutilmoqda'], paid: ['ok', 'To\'langan'], cancelled: ['off', 'Bekor qilingan'] };
  const TABS = [['overview', 'Umumiy'], ['agencies', 'Tur firmalar'], ['operators', 'Operatorlar'], ['payments', 'To\'lovlar'], ['tariffs', 'Tariflar'], ['bookings', 'Bronlar'], ['agents', 'Agentlar'], ['security', 'Xavfsizlik']];
  // Operator kabinetlari (server/operators.js): firmaning o'z login/paroli — parol panelga hech qachon qaytmaydi
  const PLATFORM = { samo: 'SAMO-Tour', pegas: 'Pegas', asialuxe: 'Asialuxe', other: 'Boshqa tizim' };
  const LINK_ST = { pending: ['wait', 'Tekshirilmagan'], ok: ['ok', 'Kirildi ✓'], failed: ['off', 'Kirib bo\'lmadi'], manual: ['past', 'Faqat havola'] };
  const LINK_ERR = {
    auth_failed: 'Login yoki parol noto\'g\'ri. Qidiruvda ishlatilmaydi (operator hisobni bloklamasin) — to\'g\'risini kiriting.',
    no_form: 'Saytda SAMO kirish formasi topilmadi — manzil yoki platforma noto\'g\'ri bo\'lishi mumkin.',
    verification_required: 'Operator sayti «robot emasman» tekshiruvini so\'radi — avtomatik kirib bo\'lmaydi.',
    unreachable: 'Operator sayti javob bermadi. Keyinroq qayta tekshiring.',
    key_lost: 'Saqlangan parolni ochib bo\'lmadi (shifrlash kaliti almashgan). Parolni qayta kiriting.'
  };
  const ERR = {
    bad_login: 'Login 3–32 belgi bo\'lsin: lotin harflari, raqamlar, nuqta, chiziqcha.',
    weak_admin_password: 'Admin paroli kamida 10 belgi bo\'lsin (128 gacha).', login_taken_admin: 'Bu login band.',
    last_admin: 'Oxirgi faol admin o\'chirilmaydi.', self: 'O\'zingizni o\'chira olmaysiz.', personal_only: '2FA faqat shaxsiy akkaunt uchun: o\'z loginingiz bilan kiring.',
    bad_code: 'Kod noto\'g\'ri. Ilovadagi joriy 6 xonali kodni yozing.',
    confirm_required: 'Tasdiqlash uchun parolingizni (2FA yoqilgan bo\'lsa kodni ham) yozing.', bad_confirm: 'Parolingiz noto\'g\'ri.',
    bad_confirm_code: '2FA kodi noto\'g\'ri yoki ishlatilgan. Ilovada yangi kod chiqishini kuting.', no_pending: '2FA sozlash muddati o\'tdi — «2FA ni yoqish»ni qayta bosing.',
    weak_password: 'Parol 8–128 belgi bo\'lsin.',
    login_taken: 'Bu login band. Boshqasini yozing.', bad_name: 'Firma nomini yozing.', bad_price: 'Narx dollarda yozilsin: 0 dan 100 000 gacha butun son.',
    no_change: 'Holat allaqachon o\'zgargan. Sahifa yangilandi.', bad_tariff: 'Tarif topilmadi yoki o\'chirilgan.',
    bad_markup: 'Ustama foizi 0 dan 50 gacha bo\'lsin.', bad_request: 'Ma\'lumot noto\'g\'ri.', bad_ip: 'IP manzil noto\'g\'ri.',
    self_ban: 'O\'zingizning IP manzilingizni bloklab bo\'lmaydi.', exempt_ip: 'Bu IP ruxsat etilganlar ro\'yxatida (SHIELD_ALLOW_IPS yoki lokal).',
    // Agentlar
    bad_search_parameters: 'Qidiruv ma\'lumotlarini tekshiring: davlat, sana, kechalar, kishilar.',
    bad_command: 'Topshiriq matnini yozing.', bad_settings: 'Sozlamalar noto\'g\'ri (ruxsat etilgan oraliqdan tashqarida).',
    bad_website: 'Operator ma\'lumotlari noto\'g\'ri (faqat HTTPS manzil).', invalid_task_transition: 'Bu vazifani endi bekor qilib bo\'lmaydi.',
    idempotency_conflict: 'Bu topshiriq allaqachon yuborilgan.', origin_rejected: 'So\'rov rad etildi (boshqa manzildan).',
    llm_key_missing: 'AI tahlilchi uchun serverda API kaliti yo\'q.', llm_provider_error: 'AI tahlilchi javob bermadi.', llm_timeout: 'AI tahlilchi javobi kechikdi.',
    // Operatorlar
    bad_url: 'Manzil noto\'g\'ri: https:// bilan boshlanadigan operator sayti kerak.', bad_platform: 'Platformani tanlang.',
    duplicate_site: 'Bu sayt katalogda allaqachon bor.', bad_operator: 'Operatorni tanlang.', bad_password: 'Parolni kiriting.',
    operators_disabled: 'Operator kabinetlari o\'chiq: serverda shifrlash kaliti bilan muammo (terminal xabarini ko\'ring).', not_found: 'Topilmadi. Sahifa yangilandi.',
    busy: 'Sinov allaqachon ketmoqda — tugashini kuting (takroriy so\'rov yuborilmadi).', live_test_disabled: 'Operatorlarni sinash serverda o\'chiq.'
  };
  // Agent vazifasi, operator integratsiyasi va ishchi holatlari: [rang klassi, matn]
  const TASK_ST = {
    queued: ['wait', 'Navbatda'], running: ['wait', 'Bajarilmoqda'], completed: ['ok', 'Yakunlandi'], partial: ['wait', 'Qisman bajarildi'],
    failed: ['off', 'Xato'], cancelled: ['past', 'Bekor qilingan'], blocked: ['past', 'Mos operator yo\'q']
  };
  const INT_ST = { verified: ['ok', 'Tasdiqlangan'], pending: ['past', 'Ulanmagan'], failed: ['off', 'Xato'] };
  const WORK_ST = { pending: ['past', 'O\'rnatilmagan'], idle: ['ok', 'Tayyor'], running: ['wait', 'Ishlamoqda'], paused: ['past', 'Pauza'], failed: ['off', 'Xato'] };
  // Operator kabineti: login .env da (OPERATOR_<ID>_LOGIN/_PASSWORD); parol panelga kelmaydi — faqat holat
  const AUTH_ST = { not_configured: ['past', 'Loginsiz'], required: ['wait', 'Login bor'], authenticated: ['ok', 'Kirildi'], manual_action: ['off', 'Kirib bo\'lmadi'] };
  const ASK = {
    destination: 'Qaysi shahar yoki kurort?', country: 'Qaysi davlat?', date: 'Uchish sanasi qachon? (masalan: 15-dekabr yoki 2026-12-15)',
    adults: 'Necha katta kishi?', nights: 'Necha kecha?', childrenAges: 'Bolalar yoshi necha?',
    departureAirport: 'Qayerdan uchiladi? (Toshkent, Samarqand, Buxoro, Urganch, Namangan, Farg\'ona, Andijon, Termiz, Navoiy, Qarshi, Nukus, Dushanbe)', budget: 'Byudjet qancha?', currency: 'Qaysi valyutada?',
    mealPlan: 'Ovqatlanish turi (BB, HB, AI...)?', hotelStars: 'Mehmonxona necha yulduzli?'
  };
  const COUNTRY_OPTS = [['tr', 'Turkiya'], ['ae', 'BAA'], ['eg', 'Misr'], ['ge', 'Gruziya'], ['az', 'Ozarbayjon'], ['th', 'Tailand'],
    ['vn', 'Vyetnam'], ['my', 'Malayziya'], ['lk', 'Shri-Lanka'], ['mv', 'Maldiv'], ['id', 'Indoneziya']];
  // Uchish shaharlari (server/live/validation.js FROM_IDS bilan bir xil)
  const FROM_OPTS = [['tas', 'Toshkent'], ['skd', 'Samarqand'], ['bhk', 'Buxoro'], ['ugc', 'Urganch'], ['nma', 'Namangan'], ['feg', 'Farg\'ona'],
    ['azn', 'Andijon'], ['tmj', 'Termiz'], ['nvi', 'Navoiy'], ['ksq', 'Qarshi'], ['ncu', 'Nukus'], ['dyu', 'Dushanbe']];
  // Ishchilar jurnali: jonli ishchi (server/owner/live-workers.js) hodisalari
  const LOG_EV = {
    adapter_search_done: 'Operatordan qidirildi', adapter_search_cached: 'Qidirildi (keshdan, 10 daqiqa ichida)',
    adapter_no_seats: 'Turlar bor, lekin joy yo\'q (mehmonxona yoki reys)', adapter_destination_no_match: 'Bu kurortga tur yo\'q',
    adapter_no_match_filters: 'Filtrlarga (ovqat, yulduz, byudjet) mos tur yo\'q', adapter_no_offers_no_country: 'Operator bu davlatga sotmaydi',
    adapter_no_offers_no_departure: 'Operatorda bu shahardan uchish yo\'q', adapter_no_offers_empty: 'Bu sana va kechalarga tur yo\'q',
    adapter_no_offers_closed: 'Operator qidiruvi vaqtincha yopiq', retry_scheduled: 'Xato — qayta urinish navbatda'
  };
  const AVAIL = { available: ['ok', 'Joy bor'], on_request: ['wait', 'So\'rov bo\'yicha'], sold_out: ['off', 'Sotuvda yo\'q'], unknown: ['past', 'Noma\'lum'] };
  const MEAL_UZ = { RO: 'Ovqatsiz', BB: 'Nonushta', HB: 'Yarim pansion', FB: 'To\'liq pansion', AI: 'Hammasi kiritilgan', UAI: 'Ultra hammasi kiritilgan' };

  const state = {
    tab: 'overview', stats: null, bookings: [], agencies: [], payments: [], tariffs: [], today: '',
    bq: '', bstatus: 'active', bproduct: '', aq: '', afilter: 'all', pfilter: 'pending', busy: false,
    ag: { data: null, error: '', draft: '', clarify: null, oq: '' },  // Agentlar bo'limi
    sec: null,                                                      // Xavfsizlik bo'limi
    fx: null,                                                       // dollar kursi { rate, date, source } — narxlar $ va so'mda
    ops: null, opsError: '',                                        // Operatorlar katalogi
    budget: null,                                                   // So'rovlar va limitlar (server/live/budget.js)
    lt: { data: null, form: null, routes: {}, sel: {}, timer: null }, // Operatorlarni sinash (server/live/tester.js)
    problems: []                                                    // Umumiy → Muammolar (server/admin.js → agencyProblems)
  };
  let es = null, agEs = null;
  let siteUrl = '/';                 // sayt manzili (admin alohida portda bo'lsa — http://localhost:3000)

  // ---------- Yordamchilar ----------
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const group = (n) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  // Narxlar ikki valyutada: bronlar dollarda (+ so'mda), tariflar va to'lovlar so'mda (+ dollarda).
  // Kurs — Markaziy bank (server/fx.js, /api/admin/me → fx); kurs yo'q bo'lsa faqat asl valyuta.
  const rate = () => (state.fx && state.fx.rate > 0 ? state.fx.rate : 0);
  const usd1 = (v) => (v == null ? '—' : '$' + group(v));
  const som1 = (v) => group(v || 0) + ' so\'m';
  const inSom = (v) => (rate() && v ? '≈ ' + som1(Math.round(v * rate() / 1000) * 1000) : '');
  const inUsd = (v) => (rate() && v ? '≈ $' + group(v / rate()) : '');
  const usd = (v) => (v == null ? '—' : usd1(v) + (inSom(v) ? ' · ' + inSom(v) : ''));
  const som = (v) => som1(v) + (inUsd(v) ? ' · ' + inUsd(v) : '');
  // To'lov summasi o'z valyutasida: yangilari dollarda, 2026-12-02 gacha bo'lganlari so'mda
  const payAmt = (p) => (p && p.currency === 'USD' ? usd(p.amount) : som(p ? p.amount : 0));
  const p2 = (n) => (n < 10 ? '0' : '') + n;
  const day = (iso) => (iso ? iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.' + iso.slice(0, 4) : '—');
  const dateOf = (ms) => { if (!ms) return '—'; const d = new Date(ms); return p2(d.getDate()) + '.' + p2(d.getMonth() + 1) + '.' + d.getFullYear(); };
  const stamp = (ms) => { if (!ms) return '—'; const d = new Date(ms); return dateOf(ms) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()); };
  const range = (b) => (!b.from ? '—' : b.from === b.to ? day(b.from) : day(b.from) + ' – ' + day(b.to));
  const tariffName = (m) => (m === 12 ? '1 yillik' : m + ' oylik');
  const daysLeft = (ms) => Math.ceil((ms - Date.now()) / 86400000);

  async function api(path, body) {
    const opts = { cache: 'no-store', credentials: 'same-origin' };
    if (body !== undefined) Object.assign(opts, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const resp = await fetch('/api/admin' + path, opts);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) { const err = new Error(data.error || 'http_' + resp.status); err.status = resp.status; err.code = data.error; throw err; }
    return data;
  }
  // Agentlar API'si (server/owner/index.js): admin sessiyasi bilan, GET / POST / PATCH
  async function agentApi(path, method, body, headers) {
    const opts = { cache: 'no-store', credentials: 'same-origin', method: method || 'GET', headers: Object.assign({}, headers || {}) };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const resp = await fetch('/api/admin/agents' + path, opts);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) { const err = new Error(data.error || 'http_' + resp.status); err.status = resp.status; err.code = data.error; throw err; }
    return data;
  }
  const uid = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID()
    : Date.now().toString(16) + '-' + Math.random().toString(16).slice(2) + '-' + Math.random().toString(16).slice(2));
  // Amal: xato bo'lsa tushunarli xabar, sessiya tugagan bo'lsa — kirish ekrani
  async function act(fn) {
    try { return await fn(); }
    catch (err) {
      if (err.status === 401) { showLogin('Sessiya tugadi, qayta kiring.'); return null; }
      toast(ERR[err.code] || 'Bajarib bo\'lmadi: ' + (err.code || err.message), true);
      if (err.code === 'no_change') load();
      return null;
    }
  }

  const logo = '<img class="logo-brand" src="images/logo-horizontal.png?v=20261120a" width="136" height="34" alt="TezBooking">';
  const brand = `<div class="tbx-brand">${logo}<em>owner</em></div>`;

  // ---------- Kirish va xabar ekranlari ----------
  function screen(title, text, form) {
    if (es) { es.close(); es = null; }
    if (agEs) { agEs.close(); agEs = null; }
    root.innerHTML = `
<main class="tbx-center">
  <div class="card tbx-login">
    ${brand}
    <h1 class="h2">${esc(title)}</h1>
    <p class="muted">${text}</p>
    ${form || ''}
  </div>
</main>`;
  }
  // Kirish: shaxsiy akkaunt (login + parol + 2FA kodi) yoki — akkaunt hali yaratilmagan bo'lsa — .env dagi umumiy parol
  let loginInfo = { accounts: false, legacy: true };
  function showLogin(error, keep) {
    // Onlayn demo (GitHub Pages, ?demo): server yo'q, .env ham yo'q — demo parolini ko'rsatamiz
    const demoPw = window.TezDemo && window.TezDemoSeed && window.TezDemoSeed.LOGINS && window.TezDemoSeed.LOGINS.admin;
    const k = keep || {};
    const hint = demoPw
      ? 'Bu demo versiya. Demo paroli: <code>' + esc(demoPw) + '</code> (haqiqiy serverdagi parol bu yerda ishlamaydi).'
      : loginInfo.accounts ? 'O\'z loginingiz va parolingiz bilan kiring. 2FA yoqilgan bo\'lsa — ilovadagi 6 xonali kod ham so\'raladi.'
        : 'Parol <code>.env</code> faylidagi <code>ADMIN_PASSWORD</code> qatorida. Kirgach, Xavfsizlik bo\'limida o\'z akkauntingizni yarating.';
    screen('Owner panelga kirish', hint, `
    <form class="tbx-form" id="login" novalidate>
      ${loginInfo.accounts ? `<label class="label" for="lg">Login</label>
      <input id="lg" class="input" autocomplete="username" required value="${esc(k.login || '')}">` : ''}
      <label class="label" for="pw">Parol</label>
      <input id="pw" class="input" type="password" autocomplete="current-password" required>
      ${k.needCode ? `<label class="label" for="otp">2FA kodi (ilovadagi 6 raqam)</label>
      <input id="otp" class="input" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>` : ''}
      <p class="tbx-error" role="alert">${esc(error || '')}</p>
      <button class="btn btn-dark" type="submit">Kirish</button>
    </form>`);
    const form = document.getElementById('login'), pw = document.getElementById('pw');
    const lg = document.getElementById('lg'), otp = document.getElementById('otp');
    if (k.password) pw.value = k.password;
    (otp || (lg && !lg.value ? lg : pw)).focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = { password: pw.value };
      if (lg) body.login = lg.value.trim();
      if (otp) body.code = otp.value.trim();
      if (lg && !body.login) { showLogin('Loginni kiriting.', k); return; }
      if (!pw.value) { showLogin('Parolni kiriting.', { login: body.login, needCode: k.needCode }); return; }
      form.querySelector('button').disabled = true;
      try { await api('/login', body); start(); }
      catch (err) {
        if (err.code === 'code_required') return showLogin('', { login: body.login, password: body.password, needCode: true });
        const msg = err.status === 429 ? 'Juda ko\'p urinish. Bir daqiqadan keyin qayta urinib ko\'ring.'
          : err.code === 'bad_code' ? '2FA kodi noto\'g\'ri yoki eskirgan. Ilovadagi yangi kodni yozing.'
          : err.code === 'login_required' ? 'Umumiy parol endi ishlamaydi — o\'z loginingiz bilan kiring.'
          : err.status === 401 ? (lg ? 'Login yoki parol noto\'g\'ri.' : 'Parol noto\'g\'ri.') : 'Server bilan aloqa yo\'q.';
        if (err.code === 'login_required') loginInfo.accounts = true;
        showLogin(msg, { login: body.login, needCode: err.code === 'bad_code' });
      }
    });
  }

  const icon = (d) => '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  const THEME_ICONS = {
    sun: icon('<circle cx="12" cy="12" r="4"></circle><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"></path>'),
    moon: icon('<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"></path>')
  };

  // ---------- Panel skeleti ----------
  function shell() {
    root.innerHTML = `
<header class="topbar">
  <div class="container tbx-top">
    ${brand}
    <span class="tbx-live" id="live"><i></i><span>Ulanmoqda…</span></span>
    <div class="tbx-top-right">
      <button type="button" class="theme-btn" id="theme-btn"></button>
      <a class="btn btn-ghost btn-sm" href="/voice">Ovozli agent</a>
      <a class="btn btn-ghost btn-sm" href="${esc(siteUrl)}" target="_blank" rel="noopener">Saytga o'tish</a>
      <button type="button" class="btn btn-ghost btn-sm" id="logout">Chiqish</button>
    </div>
  </div>
  <nav class="container tbx-tabs" aria-label="Bo'limlar" id="tabs"></nav>
</header>
<div id="demo-banner"></div>
<main class="container tbx-main" id="view"></main>
<dialog id="dlg" class="tbx-dialog" aria-labelledby="dlg-title"><div id="dlg-body"></div></dialog>
<div class="tbx-toast" id="toast" role="status" aria-live="polite"></div>`;

    // Yorug' / qorong'i rejim (js/theme.js)
    const themeBtn = document.getElementById('theme-btn');
    const paintTheme = () => {
      const dark = window.TezTheme && window.TezTheme.get() === 'dark';
      const label = dark ? "Yorug' rejim" : "Qorong'i rejim";
      themeBtn.setAttribute('aria-label', label);
      themeBtn.title = label;
      themeBtn.innerHTML = dark ? THEME_ICONS.sun : THEME_ICONS.moon;
    };
    paintTheme();
    themeBtn.addEventListener('click', () => { if (window.TezTheme) window.TezTheme.toggle(); });
    document.addEventListener('tez:theme', paintTheme);

    document.getElementById('logout').addEventListener('click', async () => {
      try { await api('/logout', {}); } catch (e) { /* baribir chiqamiz */ }
      // Shu sessiyada birinchi akkaunt yaratilgan bo'lishi mumkin — kirish formasida "Login" maydoni darhol chiqsin
      try { const me = await api('/me'); loginInfo = { accounts: !!me.accounts, legacy: me.legacy !== false }; } catch (e) { /* eski holat */ }
      showLogin();
    });
    const dlg = document.getElementById('dlg');
    dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
    // Barcha tugmalar: data-do="amal" data-id="..." (root'ga bir marta ulanadi — qayta kirilganda ikkilanmasin)
    if (!wired) {
      wired = true;
      root.addEventListener('click', onClick);
      root.addEventListener('input', onInput);
      root.addEventListener('change', onInput);
      root.addEventListener('submit', onSubmit);
      setInterval(() => { if (!document.hidden && document.getElementById('view') && !document.getElementById('dlg').open) load(); }, 30000);
    }
  }
  let wired = false;

  function drawTabs() {
    const pend = state.stats ? state.stats.pendingPayments : 0;
    document.getElementById('tabs').innerHTML = TABS.map(([id, label]) =>
      `<a href="#${id}" ${state.tab === id ? 'aria-current="page"' : ''}>${esc(label)}${id === 'payments' && pend ? ` <span class="count">${pend}</span>` : ''}</a>`).join('');
    document.getElementById('demo-banner').innerHTML = state.stats && state.stats.paymentMode === 'demo'
      ? `<div class="tbx-banner container">Demo to'lov rejimi yoqilgan: tur firmalar tarifni <b>pulsiz</b> faollashtira oladi. Haqiqiy ishga tushirishdan oldin <code>.env</code> da <code>PAYMENT_MODE=manual</code> qiling.</div>` : '';
  }

  function draw() {
    drawTabs();
    const v = document.getElementById('view');
    const keepFocus = document.activeElement && document.activeElement.id;
    const caret = keepFocus && document.activeElement.selectionStart;
    v.innerHTML = { overview: viewOverview, agencies: viewAgencies, operators: viewOperators, payments: viewPayments, tariffs: viewTariffs, bookings: viewBookings, agents: viewAgents, security: viewSecurity }[state.tab]();
    // Qidiruv maydonida (va agent topshirig'ida) yozish davom etsin
    if (keepFocus) {
      const el = document.getElementById(keepFocus);
      if (el && el.matches('input[type=search], #ag-cmd')) { el.focus(); try { el.setSelectionRange(caret, caret); } catch (e) { /* yo'q */ } }
    }
  }
  // Foydalanuvchi forma maydonini to'ldirayotgan bo'lsa, avtomatik yangilanish uni o'chirib yubormasin
  function editing() {
    const el = document.activeElement;
    return !!(el && el.closest && el.closest('#view form') && el.matches('input:not([type=search]):not([type=checkbox]), select, textarea:not(#ag-cmd)'));
  }

  // ---------- Umumiy ----------
  function tiles(list) {
    return `<div class="tbx-stats">${list.map(([label, value, sub, link]) => `
      <${link ? `a href="#${link}"` : 'div'} class="card tbx-tile${link ? ' tbx-tile-link' : ''}"><span class="label">${esc(label)}</span><strong>${esc(value)}</strong>${sub ? `<span class="hint">${esc(sub)}</span>` : ''}</${link ? 'a' : 'div'}>`).join('')}</div>`;
  }
  // Telegram bot holati (Umumiy bo'lim): o'chib qolsa owner darhol ko'radi
  const BOT_ERR = {
    off: 'Serverda token yo\'q yoki noto\'g\'ri.',
    token: 'Telegram tokenni qabul qilmadi: token almashtirilgan bo\'lishi mumkin.',
    conflict: 'Shu bot boshqa joyda ham ishlayapti: o\'sha nusxani to\'xtating.',
    network: 'Telegram bilan aloqa yo\'q, bot o\'zi qayta urinmoqda.'
  };
  function viewBot(b) {
    if (!b) return '';
    if (b.ok) return `<p class="hint">Telegram bot: <b>@${esc(b.username)}</b> ishlayapti.</p>`;
    return `<div class="card tbx-notice"><b>Telegram bot ishlamayapti.</b> ${esc(BOT_ERR[b.error] || 'Bot ishga tushmoqda.')}</div>`;
  }
  function viewOverview() {
    const s = state.stats; if (!s) return '<p class="muted">Yuklanmoqda…</p>';
    const products = Object.keys(PRODUCT).map(p => {
      const v = s.byProduct[p] || { n: 0, sum: 0 };
      return `<span class="tbx-chip tbx-p-${p}"><b>${esc(PRODUCT[p])}</b> ${v.n} ta · ${esc(usd(v.sum))}</span>`;
    }).join('');
    const expiring = state.agencies.filter(a => a.active && daysLeft(a.paidUntil) <= 14);
    const SEV = { high: ['off', 'Muhim'], warn: ['wait', 'Diqqat'], info: ['past', "Ma'lumot"] };
    const actionFor = (p) => p.kind === 'pending_payment' ? `<a class="btn btn-sm" href="#payments">To'lovni ko'rish</a>`
      : (p.kind === 'operator_login_failed' || p.kind === 'no_operators') ? `<button type="button" class="btn btn-sm" data-do="agencyOps" data-id="${esc(p.agencyId)}">Operatorlar</button>`
        : (p.kind === 'expired' || p.kind === 'expiring' || p.kind === 'no_tariff' || p.kind === 'blocked') ? `<button type="button" class="btn btn-sm" data-do="goAgency" data-id="${esc(p.agencyId)}">Firmani ochish</button>` : '';
    const problems = state.problems || [];
    return `
<section class="card tbx-table-card" aria-labelledby="h-prob">
  <h1 id="h-prob" class="h2">Muammolar <span class="count">${problems.filter(p => p.severity !== 'info').length}</span></h1>
  <p class="hint">Qaysi tur firmada nima e'tibor talab qiladi: to'lov kutilmoqda, tarif tugagan yoki tugayapti, operator logini ishlamayapti va h.k.</p>
  ${!problems.length ? '<p class="tbx-empty muted">Hammasi joyida — muammo yo\'q.</p>' : `
  <div class="tbx-scroll"><table class="tbx-table">
    <thead><tr><th>Firma</th><th>Muammo</th><th>Daraja</th><th><span class="sr-only">Amal</span></th></tr></thead>
    <tbody>${problems.map(p => `
      <tr><td data-th="Firma"><b>${esc(p.name)}</b><span class="hint tbx-sub"><code>${esc(p.login)}</code></span></td>
        <td data-th="Muammo">${esc(p.text)}</td>
        <td data-th="Daraja"><span class="tbx-status tbx-s-${SEV[p.severity][0]}">${esc(SEV[p.severity][1])}</span></td>
        <td class="tbx-actions">${actionFor(p)}</td></tr>`).join('')}</tbody>
  </table></div>`}
</section>
${viewBot(s.bot)}
<section aria-labelledby="h-ov1">
  <h1 id="h-ov1" class="h2">Tur firmalar va tushum</h1>
  ${tiles([
    ['Tur firmalar', s.agencies, 'jami ro\'yxatdan o\'tgan', 'agencies'],
    ['To\'lagan firmalar', s.paidAgencies, 'tarifi hozir faol', 'agencies'],
    ['Kutilayotgan to\'lovlar', s.pendingPayments, s.pendingPayments ? 'tasdiqlash kerak' : 'hammasi ko\'rib chiqilgan', 'payments'],
    ['Shu oy tushum', usd1(s.revenueMonth), [inSom(s.revenueMonth), s.revenueMonthUzs ? '+ ' + som1(s.revenueMonthUzs) + ' (eski)' : '', 'tasdiqlangan to\'lovlar'].filter(Boolean).join(' · ')],
    ['Jami tushum', usd1(s.revenueTotal), [inSom(s.revenueTotal), s.revenueTotalUzs ? '+ ' + som1(s.revenueTotalUzs) + ' (eski, so\'mda)' : ''].filter(Boolean).join(' · ')]
  ])}
  ${rate() ? `<p class="hint">Kurs: 1 $ = ${esc(group(rate()))} so'm${state.fx.source === 'cbu' ? ' (Markaziy bank' + (state.fx.date ? ', ' + esc(state.fx.date) : '') + ')' : ' (taxminiy — Markaziy bank kursi olinmadi)'}</p>` : ''}
  ${expiring.length ? `<div class="card tbx-notice"><b>Tarifi 14 kun ichida tugaydi:</b> ${expiring.map(a => `${esc(a.name)} (${dateOf(a.paidUntil)})`).join(', ')}</div>` : ''}
</section>
<section aria-labelledby="h-ov2">
  <h2 id="h-ov2" class="h2">Bronlar</h2>
  ${tiles([
    ['Faol bronlar', (s.byStatus.confirmed || 0) + (s.byStatus.requested || 0), '', 'bookings'],
    ['Hozir safarda', s.inTrip, 'bugun band kunlari ichida'],
    ['Kelgusi', s.upcoming, 'safari hali boshlanmagan'],
    ['Shu oy yangi', s.thisMonth, 'bekor qilinganlari bilan'],
    ['Faol bronlar summasi', usd1(s.activeSum), [inSom(s.activeSum), 'netto narx'].filter(Boolean).join(' · ')],
    ['Bekor qilingan', s.byStatus.cancelled || 0, '']
  ])}
  <div class="tbx-products">${products}</div>
</section>`;
  }

  // ---------- Tur firmalar ----------
  function agencyState(a) {
    if (a.status === 'blocked') return ['off', 'Bloklangan'];
    if (a.active) {
      const d = daysLeft(a.paidUntil);
      return [d <= 14 ? 'wait' : 'ok', dateOf(a.paidUntil) + ' gacha' + (d <= 14 ? ' (' + d + ' kun)' : '')];
    }
    return a.paidUntil ? ['past', 'Muddati tugagan'] : ['past', 'Tarif olinmagan'];
  }
  function viewAgencies() {
    const q = state.aq.trim().toLowerCase();
    const list = state.agencies.filter(a =>
      (state.afilter === 'all' || (state.afilter === 'paid' && a.active) || (state.afilter === 'unpaid' && !a.active && a.status === 'active') || (state.afilter === 'blocked' && a.status === 'blocked')) &&
      (!q || (a.name + ' ' + a.login + ' ' + a.phone + ' ' + a.contact).toLowerCase().indexOf(q) >= 0));
    const seg = [['all', 'Hammasi'], ['paid', 'To\'lagan'], ['unpaid', 'To\'lamagan'], ['blocked', 'Bloklangan']];
    const tariffOpts = state.tariffs.filter(t => t.active).map(t => `<option value="${t.id}">${esc(tariffName(t.months))} — ${esc(usd(t.price))}</option>`).join('');
    return `
<section class="card tbx-table-card" aria-labelledby="h-new">
  <h1 id="h-new" class="h2">Yangi tur firma</h1>
  <p class="hint">Login va parolni firmaga bering — u saytga shu bilan kiradi. Parolni bo'sh qoldirsangiz, avtomatik yaratiladi.</p>
  <form class="tbx-grid-form" id="f-agency" autocomplete="off">
    <label><span class="label">Firma nomi *</span><input class="input input-sm" name="name" required maxlength="120"></label>
    <label><span class="label">Login *</span><input class="input input-sm" name="login" required pattern="[A-Za-z0-9._\\-]{3,32}" maxlength="32" placeholder="masalan: sayyoh"></label>
    <label><span class="label">Telefon</span><input class="input input-sm" name="phone" maxlength="40" placeholder="+998 90 123 45 67"></label>
    <label><span class="label">Mas'ul shaxs</span><input class="input input-sm" name="contact" maxlength="120"></label>
    <label><span class="label">Ustama, %</span><input class="input input-sm" name="markup" type="number" min="0" max="50" step="0.5" value="10" title="Firma oladigan foiz: mijoz narxi = netto + foiz"></label>
    <label><span class="label">Parol</span><input class="input input-sm" name="password" minlength="8" maxlength="64" placeholder="avtomatik"></label>
    <button class="btn btn-dark" type="submit">Qo'shish</button>
  </form>
</section>
<section class="card tbx-table-card" aria-labelledby="h-ag">
  <div class="tbx-toolbar">
    <h2 id="h-ag" class="h2">Tur firmalar <span class="count">${list.length}</span></h2>
    <input id="aq" class="input input-sm tbx-search" type="search" placeholder="Qidirish: nomi, login, telefon…" value="${esc(state.aq)}" aria-label="Firmalarni qidirish">
    <div class="seg" role="group" aria-label="Holat">${seg.map(([v, l]) => `<button type="button" data-do="afilter" data-id="${v}" aria-pressed="${state.afilter === v}">${l}</button>`).join('')}</div>
  </div>
  ${!list.length ? `<p class="tbx-empty muted">${state.agencies.length ? 'Filtrga mos firma topilmadi.' : 'Hali tur firmalar yo\'q. Yuqoridagi forma orqali qo\'shing.'}</p>` : `
  <div class="tbx-scroll"><table class="tbx-table">
    <thead><tr><th>Firma</th><th>Login</th><th>Tarif</th><th class="num">Bronlar</th><th class="num">To'lagan</th><th>Oxirgi kirish</th><th><span class="sr-only">Amallar</span></th></tr></thead>
    <tbody>${list.map(a => {
      const st = agencyState(a);
      return `
      <tr class="${a.status === 'blocked' ? 'is-off' : ''}">
        <td data-th="Firma"><b>${esc(a.name)}</b><span class="hint tbx-sub">${esc([a.contact, a.phone].filter(Boolean).join(' · ') || '—')}</span><span class="hint tbx-sub">Ustama ${esc(a.markup != null ? a.markup : 10)}%${a.source === 'self' ? ' · o\'zi ro\'yxatdan o\'tgan' : ''}</span></td>
        <td data-th="Login"><code>${esc(a.login)}</code></td>
        <td data-th="Tarif"><span class="tbx-status tbx-s-${st[0]}">${esc(st[1])}</span>${a.pending ? `<a class="hint tbx-sub" href="#payments">${a.pending} ta to'lov kutilmoqda</a>` : ''}</td>
        <td data-th="Bronlar" class="num">${a.bookings}</td>
        <td data-th="To'lagan" class="num nowrap">${esc(usd(a.paidTotal) + (a.paidTotalUzs ? ' + ' + som1(a.paidTotalUzs) : ''))}</td>
        <td data-th="Oxirgi kirish" class="nowrap">${esc(stamp(a.lastLogin))}</td>
        <td class="tbx-actions">
          <form class="tbx-inline" data-form="extend" data-id="${a.id}">
            <select class="input input-sm" name="tariff" aria-label="Tarif">${tariffOpts}</select>
            <button class="btn btn-sm" type="submit">Tarif berish</button>
          </form>
          <button type="button" class="btn btn-sm" data-do="agencyOps" data-id="${a.id}" title="Firmaning operator kabinetlari (login va parol)">Operatorlar${a.operators && a.operators.n ? ` <span class="count">${a.operators.n}</span>` : ''}${a.operators && a.operators.failed ? ` <span class="tbx-status tbx-s-off">${a.operators.failed} xato</span>` : ''}</button>
          <button type="button" class="btn btn-sm" data-do="editAgency" data-id="${a.id}">Tahrirlash</button>
          <button type="button" class="btn btn-sm" data-do="resetPw" data-id="${a.id}">Parol berish</button>
          ${a.status === 'blocked'
            ? `<button type="button" class="btn btn-sm" data-do="unblock" data-id="${a.id}">Faollashtirish</button>`
            : `<button type="button" class="btn btn-sm tbx-danger" data-do="block" data-id="${a.id}">Bloklash</button>`}
        </td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>`}
</section>`;
  }

  // ---------- Operatorlar katalogi (server/operators.js) ----------
  const opStatus = (op) => (!op.enabled ? ['past', 'O\'chirilgan']
    : op.searchable ? (op.loginOnly ? ['ok', 'Qidiruvda · firma logini bilan'] : ['ok', 'Qidiruvda · ochiq + firma logini'])
      : ['past', 'Faqat havola (avtomatik qidiruv yo\'q)']);
  function viewOperators() {
    if (state.opsError) return `<section class="card tbx-table-card"><p class="tbx-error">${esc(state.opsError)}</p></section>`;
    const list = state.ops;
    if (!list) return '<section class="card tbx-table-card"><p class="muted">Yuklanmoqda…</p></section>';
    return viewCoverage() + viewTester(list) + viewSearchLog(list) + viewPrefetch(list) + viewBudget(list) + `
<section class="card tbx-table-card" aria-labelledby="h-opnew">
  <h1 id="h-opnew" class="h2">Yangi operator qo'shish</h1>
  <p class="hint">Operatorning agentlik kabineti manzilini kiriting. <b>SAMO-Tour</b> saytlari (manzilida odatda <code>search_tour</code> yoki <code>cl_refer</code> bo'ladi)
    darhol qidiruvga ulanadi: firmaga login/parol berilgach, qidiruv o'sha firmaning kabineti orqali ishlaydi.
    <b>Boshqa tizim</b> — avtomatik qidiruv hali yo'q: firma uchun sayt havolasi va login saqlanadi, agent operator saytiga o'zi kiradi.</p>
  <form class="tbx-grid-form" data-form="addOperator" autocomplete="off">
    <label><span class="label">Operator nomi *</span><input class="input input-sm" name="name" required minlength="2" maxlength="60" placeholder="masalan: Sun Way Tour"></label>
    <label><span class="label">Kabinet manzili *</span><input class="input input-sm" name="url" type="url" required pattern="https://.+" placeholder="https://online.operator.uz/search_tour"></label>
    <label><span class="label">Platforma</span><select class="input input-sm" name="platform"><option value="samo">SAMO-Tour (avtomatik qidiruv)</option><option value="other">Boshqa tizim (faqat havola)</option></select></label>
    <label class="check" title="Operator saytida loginsiz ochiq qidiruv bo'lsa — barcha firmalar va mehmonlar uchun ham qidiriladi"><input type="checkbox" name="open"><span>Ochiq qidiruv (loginsiz, hamma uchun)</span></label>
    <button class="btn btn-dark" type="submit">Qo'shish</button>
  </form>
</section>
<section class="card tbx-table-card" aria-labelledby="h-ops">
  <h2 id="h-ops" class="h2">Operatorlar <span class="count">${list.length}</span></h2>
  <p class="hint">Firmaga operator ulash: <a href="#agencies">Tur firmalar</a> → «Operatorlar» tugmasi. Kodga kiritilgan operatorlarni o'chirib bo'lmaydi.</p>
  <div class="tbx-scroll"><table class="tbx-table">
    <thead><tr><th>Operator</th><th>Platforma</th><th>Holat</th><th class="num">Ulangan firmalar</th><th><span class="sr-only">Amallar</span></th></tr></thead>
    <tbody>${list.map(op => {
      const st = opStatus(op);
      return `
      <tr class="${op.enabled ? '' : 'is-off'}">
        <td data-th="Operator"><b>${esc(op.name)}</b>${op.site ? `<a class="hint tbx-sub" href="${esc(op.site)}" target="_blank" rel="noopener noreferrer">${esc(op.site)}</a>` : ''}</td>
        <td data-th="Platforma">${esc(PLATFORM[op.platform] || op.platform)}${op.builtin ? '<span class="hint tbx-sub">kodda</span>' : ''}</td>
        <td data-th="Holat"><span class="tbx-status tbx-s-${st[0]}">${esc(st[1])}</span></td>
        <td data-th="Ulangan firmalar" class="num">${op.agencies}</td>
        <td class="tbx-actions">${op.builtin ? '' : `
          <button type="button" class="btn btn-sm" data-do="opToggle" data-id="${esc(op.id)}">${op.enabled ? 'O\'chirish' : 'Yoqish'}</button>
          ${op.searchable || !op.enabled ? `<button type="button" class="btn btn-sm" data-do="opOpen" data-id="${esc(op.id)}">${op.loginOnly ? 'Ochiq qidiruvni yoqish' : 'Faqat firma logini bilan'}</button>` : ''}
          <button type="button" class="btn btn-sm tbx-danger" data-do="opDelete" data-id="${esc(op.id)}">Katalogdan olib tashlash</button>`}
        </td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>
</section>`;
  }

  // Qidiruvlar jurnali: har qidiruv (ID) — har operator bo'yicha aniq holat va hisob:
  // sahifalar → operator qaytargan → o'qilgan → filtrdan o'tgan → qaytarilgan, tushib qolganlar sababi bilan
  const OUTCOME = {
    ok: ['ok', 'Paket berdi'], empty: ['wait', 'Javob berdi: paket yo\'q'], no_route: ['wait', 'Yo\'nalish moslanmagan'],
    stale: ['wait', 'Eski natija'], timeout: ['off', 'Operator javob bermadi (vaqt tugadi)'], no_answer: ['off', 'Operator xatosi'],
    queue_timeout: ['wait', 'Navbatda vaqt tugadi (operator so\'ralmadi)'], down: ['off', 'Sayt javob bermayapti — pauza, so\'ralmadi'],
    auth: ['off', 'Login kerak'], manual: ['off', 'Qo\'lda tekshirish kerak (CAPTCHA)'], rejected: ['off', 'Operator so\'rovni rad etdi'],
    busy: ['wait', 'Limit / band'], blocked: ['off', 'Manba bloklandi (operator manzili o\'zgargan)']
  };
  // Standart holat kodlari (jurnal va hisobotlar uchun bir xil nom)
  const CODE = { ok: 'SUCCESS', empty: 'NO_RESULTS', no_route: 'NO_ROUTE', stale: 'STALE', timeout: 'OPERATOR_TIMEOUT', no_answer: 'OPERATOR_ERROR',
    queue_timeout: 'QUEUE_TIMEOUT', down: 'OPERATOR_TIMEOUT · PAUSED', auth: 'AUTH_REQUIRED', manual: 'CAPTCHA_REQUIRED', rejected: 'REJECTED',
    busy: 'RATE_LIMITED', blocked: 'SOURCE_BLOCKED' };
  const codeNote = (o) => CODE[o.outcome] ? `<span class="hint tbx-sub"><code>${CODE[o.outcome]}</code></span>` : '';
  const DROP = { unreadable: 'o\'qilmadi', dup: 'takror', date: 'sana', nights: 'tunlar', hotel: 'mehmonxona', city: 'kurort' };
  // "Qisman natija" — keyingi sahifalar nega olinmadi (server: stoppedBy)
  const STOP = { verification_required: 'keyingi sahifada CAPTCHA — qo\'lda tekshirish kerak', timeout: 'keyingi sahifa vaqtida kelmadi',
    deadline: 'vaqt chegarasi tugadi', empty_page: 'operator bo\'sh sahifa qaytardi', throttled: 'so\'rov limiti tugadi', error: 'keyingi sahifada operator xatosi' };
  // Xato tafsiloti: qaysi bosqichda (sahifa/ro'yxatlar yoki narx sahifalari), operator HTTP holati, tarmoq kodi
  const PHASE = { meta: 'sahifa va ro\'yxatlarni ochishda', search: 'narx sahifalarida' };
  const detailNote = (o) => {
    const d = o.detail;
    if (!d) return '';
    const parts = [d.phase ? PHASE[d.phase] || d.phase : '', d.phaseMs != null ? sec1(d.phaseMs) + ' dan keyin' : '', d.http ? 'HTTP ' + d.http : '', d.code || ''].filter(Boolean);
    return parts.length ? `<span class="hint tbx-sub">${esc(parts.join(' · '))}</span>` : '';
  };
  const partialNote = (o) => o.incomplete ? `<span class="hint tbx-sub">Qisman natija${o.stoppedBy ? ': ' + esc(STOP[o.stoppedBy] || o.stoppedBy) : ''}</span>` : '';
  const sec1 = (ms) => (ms == null ? '—' : (ms / 1000).toFixed(1) + ' s');
  // Navbatda kutgan va operatorni kutgan vaqt (bazadan berilganida yo'q)
  const waitSplit = (o) => (o.queueMs != null ? `<span class="hint tbx-sub">navbat ${sec1(o.queueMs)} · operator ${sec1(o.opMs)}${o.sent === false ? ' · so\'ralmadi' : ''}</span>` : '');
  // ---------- Operatorlarni sinash: «Yakka test» (aynan bitta operator) va «Navbat bilan sinash» (birin-ketin) ----------
  // Saytdagi operator belgisi — faqat ekran filtri; bu yerda esa serverda faqat tanlangan operator so'raladi.
  // Sukutdagi yo'nalish — taklif (oldingi jonli tekshiruvlarda shu operatorda paket bo'lgan yo'nalish); har operator uchun o'zgartiring.
  const LT_ROUTE = { kompas: 'my', easybooking: 'tr', kazunion: 'ae', prestige: 'vn', asialuxe: 'ae', pegas: 'tr', fstravel: 'tr', flykhiva: 'tr',
    crystalbay: 'tr', savtour: 'az', vietratour: 'vn', selfie: 'ae', malva: 'tr', centrum: 'ae', aqua: 'tr' };
  const LT_FIELDS = [['from', 'Qayerdan'], ['date', 'Jo\'nash sanasi'], ['dateTo', 'Oraliq oxiri (ixtiyoriy)'], ['nights', 'Tunlar'], ['adults', 'Kattalar'], ['children', 'Bolalar yoshi (vergul bilan)']];
  function ltForm() {
    if (!state.lt.form) {
      const d = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
      state.lt.form = { from: 'tas', date: d, dateTo: '', nights: '7', adults: '2', children: '' };
    }
    return state.lt.form;
  }
  const ltOps = (list) => (list || []).filter(op => op.enabled && op.searchable);
  const ltRunning = () => !!(state.lt.data && state.lt.data.job && state.lt.data.job.running);
  function ltRow(x, name) {
    const r = x.result;
    const p = x.params || {};
    const sent = [String(p.from || '').toUpperCase() + '→' + String(p.country || '').toUpperCase(), p.date + (p.dateTo ? '…' + p.dateTo : ''),
      p.nights ? p.nights + ' tun' : '', (p.adults || '?') + '+' + (p.children ? String(p.children).split(',').length : 0)].filter(Boolean).join(' · ');
    if (!r) {
      const st = x.status === 'running' ? ['wait', 'Bajarilmoqda…'] : x.status === 'queued' ? ['past', 'Navbatda (oldingisi tugashini kutadi)'] : ['off', 'Xato: ' + (x.error || '')];
      return `<tr><td data-th="Qidiruv">—</td><td data-th="Operator"><b>${esc(name(x.op))}</b></td><td data-th="Yuborildi">${esc(sent)}</td>
        <td data-th="Holat"><span class="tbx-status tbx-s-${st[0]}">${esc(st[1])}</span></td><td data-th="Kutish" class="num">—</td><td data-th="Hisob" class="num">—</td><td data-th="Taqqoslash">—</td><td data-th="Namuna">—</td></tr>`;
    }
    const st = OUTCOME[r.outcome] || ['wait', r.outcome];
    const k = r.stats;
    const funnel = k ? `${k.pages} s. · qaytdi ${k.read} → o'qildi ${k.parsed} → mos ${k.kept} → ko'rinadi ${k.returned != null ? k.returned : r.count}` : `ko'rinadi ${r.count}`;
    const drop = k && k.drop ? Object.keys(k.drop).map(d => (DROP[d] || d) + ' ' + k.drop[d]).join(', ') : '';
    const src = r.sent ? 'Yangi (operatordan hozir)' : r.paused === 'captcha' ? 'So\'ralmadi: CAPTCHA pauzasi' : r.paused === 'down' ? 'So\'ralmadi: sayt pauzada' : 'So\'ralmadi';
    const saved = r.saved ? `Bazada saqlangan: ${r.saved.count} ta (${stamp(r.saved.at)})` : 'Bazada saqlangan natija yo\'q';
    const g = r.general;
    const gen = g ? `Umumiy qidiruv <code>${esc(g.searchId)}</code>: ${esc((OUTCOME[g.outcome] || [0, g.outcome])[1])}, ${g.count} ta${g.queueMs != null ? ' · navbat ' + sec1(g.queueMs) + ' · operator ' + sec1(g.opMs) : g.source === 'db' ? ' · bazadan' : ''}`
      : 'Shu mezonlar bilan umumiy qidiruv yo\'q';
    const smp = (r.sample || []).map(o => `${esc(o.hotel)} · ${esc(o.depDate || o.checkIn)}${o.tariff ? ' · tarif ' + esc(o.tariff) : ''} · <b>${o.price == null ? 'narxsiz' : esc(o.price) + ' ' + esc(o.currency)}</b>${o.opPrice != null ? ' (' + esc(o.opPrice) + ' ' + esc(o.opCurrency) + ')' : ''}${o.avail === 'stop' || o.seats === 'none' ? ' · joy yo\'q' : ''}`).join('<br>');
    return `<tr>
      <td data-th="Qidiruv"><code>${esc(r.searchId)}</code><span class="hint tbx-sub">${esc(stamp(r.at).slice(11))}</span></td>
      <td data-th="Operator"><b>${esc(name(x.op))}</b></td>
      <td data-th="Yuborildi">${esc(sent)}</td>
      <td data-th="Holat"><span class="tbx-status tbx-s-${st[0]}">${esc(st[1])}</span>${codeNote(r)}${partialNote(r)}${detailNote(r)}${r.error && ['timeout', 'manual', 'queue_timeout', 'down'].indexOf(r.outcome) < 0 ? `<span class="hint tbx-sub">${esc(r.error)}</span>` : ''}<span class="hint tbx-sub">${esc(src)}</span></td>
      <td data-th="Kutish" class="num">navbat ${sec1(r.queueMs)}<span class="hint tbx-sub">operator ${sec1(r.opMs)}</span>${r.overSiteWait ? `<span class="hint tbx-sub">umumiy qidiruv chegarasidan (${sec1(r.siteWaitMs)}) uzun</span>` : ''}</td>
      <td data-th="Hisob" class="num">${esc(funnel)}${drop ? `<span class="hint tbx-sub">tushdi: ${esc(drop)}</span>` : ''}</td>
      <td data-th="Taqqoslash"><span class="hint">${esc(saved)}</span><span class="hint tbx-sub">${gen}</span></td>
      <td data-th="Namuna">${smp || '—'}</td>
    </tr>`;
  }
  function viewTester(list) {
    const ops = ltOps(list);
    if (!ops.length) return '';
    const f = ltForm();
    const running = ltRunning();
    const name = (id) => (list.find(o => o.id === id) || { name: id }).name;
    const d = state.lt.data;
    const job = d && d.job;
    // Joriy ish (hali tugamaganlari) + oxirgi natijalar
    const pending = job && job.running ? job.items.filter(x => x.status === 'queued' || x.status === 'running') : [];
    const rows = pending.concat((d && d.history) || []).slice(0, 40).map(x => ltRow(x, name)).join('');
    const lastOf = (id) => ((d && d.history) || []).find(h => h.op === id && h.result);
    const fld = ([k, label]) => k === 'from'
      ? `<label><span class="label">${label}</span><select class="input input-sm" data-lt-f="from">${FROM_OPTS.map(([v, l]) => `<option value="${v}" ${f.from === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`
      : `<label><span class="label">${label}</span><input class="input input-sm" data-lt-f="${k}" value="${esc(f[k])}" ${k === 'date' || k === 'dateTo' ? 'type="date"' : k === 'children' ? 'placeholder="masalan: 5,9"' : 'type="number" min="1" max="' + (k === 'nights' ? 30 : 9) + '"'} ${k === 'date' || k === 'nights' || k === 'adults' ? 'required' : ''}></label>`;
    return `
<section class="card tbx-table-card" aria-labelledby="h-lt">
  <h1 id="h-lt" class="h2">Operatorlarni sinash</h1>
  <p class="hint"><b>Yakka test</b> — serverda aynan bitta operatorga qidiruv yuboriladi (boshqalari ishga tushmaydi, bazadagi natija ishlatilmaydi).
    <b>Navbat bilan sinash</b> — belgilangan operatorlar birin-ketin: biri tugagach keyingisi boshlanadi. Bir vaqtda bitta sinov; qayta bosish takroriy so'rov yubormaydi.
    CAPTCHA yoki «sayt pauzada» bo'lsa operatorga so'rov yuborilmaydi va qayta urinilmaydi — «Qo'lda tekshirish kerak».
    Har operator uchun o'z kabinetida paket bor yo'nalishni tanlang (sukutdagisi — oldingi tekshiruvlardagi taklif). Bitta yo'nalish bilan hamma operatorga baho bermang.
    Natijada: navbatda va operatorni kutgan vaqt alohida, operator qaytargan → o'qilgan → mos → ko'rinadigan paketlar, bazadagi saqlangan natija va shu mezonlardagi oxirgi umumiy qidiruv.</p>
  <form data-form="ltRun" autocomplete="off">
    <div class="tbx-grid-form">${LT_FIELDS.map(fld).join('')}</div>
    <div class="tbx-scroll"><table class="tbx-table">
      <thead><tr><th>Operator</th><th>Yo'nalish</th><th>Oxirgi sinov</th><th><span class="sr-only">Amallar</span></th></tr></thead>
      <tbody>${ops.map(op => {
        const c = state.lt.routes[op.id] || LT_ROUTE[op.id] || 'tr';
        const last = lastOf(op.id);
        const lst = last ? (OUTCOME[last.result.outcome] || ['wait', last.result.outcome]) : null;
        return `<tr>
          <td data-th="Operator"><label class="check"><input type="checkbox" data-lt-sel="${esc(op.id)}" ${state.lt.sel[op.id] !== false ? 'checked' : ''}><span><b>${esc(op.name)}</b></span></label></td>
          <td data-th="Yo'nalish"><select class="input input-sm" data-lt-route="${esc(op.id)}">${COUNTRY_OPTS.map(([v, l]) => `<option value="${v}" ${c === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></td>
          <td data-th="Oxirgi sinov">${lst ? `<span class="tbx-status tbx-s-${lst[0]}">${esc(lst[1])}</span><span class="hint tbx-sub">${esc(String(last.params.country || '').toUpperCase())} · ${last.result.count} ta · navbat ${sec1(last.result.queueMs)} · operator ${sec1(last.result.opMs)}</span>` : '<span class="hint">—</span>'}</td>
          <td class="tbx-actions"><button type="button" class="btn btn-sm" data-do="ltOne" data-id="${esc(op.id)}" ${running ? 'disabled' : ''}>Yakka test</button></td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>
    <p class="tbx-actions"><button class="btn btn-dark" type="submit" ${running ? 'disabled' : ''}>${running ? 'Sinov ketmoqda…' : 'Navbat bilan sinash (belgilanganlar)'}</button></p>
  </form>
  ${rows ? `<div class="tbx-scroll"><table class="tbx-table"><thead><tr><th>Qidiruv ID</th><th>Operator</th><th>Yuborildi</th><th>Holat</th><th class="num">Kutish</th><th class="num">Hisob</th><th>Taqqoslash</th><th>Namuna (operator summasi)</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
</section>`;
  }
  // ---------- Operator × yo'nalish matritsasi: faqat haqiqiy qidiruvlardan (sayt, bot, fon, rejali yig'ish, sinov) ----------
  const COV = {
    SUCCESS: ['ok', 'Paket bor'], NO_RESULTS: ['wait', 'Paket yo\'q'], UNSUPPORTED: ['past', 'Yo\'nalish yo\'q'], DEPARTURE_UNSUPPORTED: ['past', 'Jo\'nash shahri yo\'q'],
    MAPPING_MISSING: ['wait', 'Moslama yo\'q'], QUEUE_TIMEOUT: ['wait', 'Navbatda qoldi'], OPERATOR_TIMEOUT: ['off', 'Javob bermadi'],
    AUTH_REQUIRED: ['off', 'Ruxsat/login kerak'], CAPTCHA_REQUIRED: ['off', 'CAPTCHA'], SOURCE_BLOCKED: ['off', 'Manba bloklangan'],
    RATE_LIMITED: ['wait', 'Limit'], REJECTED: ['off', 'Rad etdi'], OPERATOR_ERROR: ['off', 'Operator xatosi'], NOT_TESTED: ['past', 'Sinalmagan']
  };
  function covCell(opId, cc, c) {
    const st = COV[c.code] || ['past', c.code];
    const l = c.last || {};
    const tip = [c.code, l.at ? 'oxirgi: ' + stamp(l.at) + (l.sent === false ? ' (so\'ralmadi)' : '') : '', l.reason ? 'sabab: ' + l.reason : '',
      c.lastOk ? 'oxirgi muvaffaqiyat: ' + stamp(c.lastOk.at) + ', ' + c.lastOk.count + ' ta' + (c.lastOk.partial ? ' (qisman)' : '') : '',
      c.lastFail ? 'oxirgi xato: ' + stamp(c.lastFail.at) + ' ' + c.lastFail.code + (c.lastFail.reason ? ' (' + c.lastFail.reason + ')' : '') : '',
      c.runs ? `muvaffaqiyat: ${c.successRate}% (${c.runs} ta so'rov)` : '', c.medianMs != null ? 'vaqt: mediana ' + sec1(c.medianMs) + ', P95 ' + sec1(c.p95Ms) : '',
      c.queueTimeouts ? 'navbatda qolgan: ' + c.queueTimeouts + ' marta' : ''].filter(Boolean).join('\n');
    const sub = c.code === 'NOT_TESTED' ? '' : [l.count ? l.count + ' ta' : '', c.medianMs != null ? sec1(c.medianMs) : '', c.runs ? c.successRate + '%' : ''].filter(Boolean).join(' · ');
    return `<td data-th="${esc(cc.toUpperCase())}" title="${esc(tip)}"><button type="button" class="btn btn-sm tbx-cov" data-do="covTest" data-id="${esc(opId)}" data-cc="${esc(cc)}" ${ltRunning() ? 'disabled' : ''}
      aria-label="${esc(opId + ' ' + cc.toUpperCase() + ': ' + st[1] + '. Yakka test')}"><span class="tbx-status tbx-s-${st[0]}">${esc(st[1])}</span></button>${sub ? `<span class="hint tbx-sub">${esc(sub)}</span>` : ''}</td>`;
  }
  function viewCoverage() {
    const m = state.coverage;
    if (!m || !m.rows || !m.rows.length) return '';
    const label = (cc) => (COUNTRY_OPTS.find(([v]) => v === cc) || [cc, cc.toUpperCase()])[1];
    return `
<section class="card tbx-table-card" aria-labelledby="h-cov">
  <h1 id="h-cov" class="h2">Operator × yo'nalish</h1>
  <p class="hint">Har katakda — shu operator va davlat bo'yicha oxirgi <b>haqiqiy</b> qidiruv natijasi (sayt, bot, fon yangilash, rejali yig'ish, sinov).
    Bazadan berilgan javoblar hisoblanmaydi, soxta ma'lumot yo'q. «Sinalmagan» — hali so'ralmagan. Foiz — operator javob bergan so'rovlar ulushi
    («yo'nalish yo'q» xato emas; xato «paket yo'q» deb sanalmaydi). Tafsilot — katak ustida turing. Katakni bosish — shu yo'nalishda yakka test
    (sana, tunlar va mehmonlar «Operatorlarni sinash» formasidan).</p>
  <div class="tbx-scroll"><table class="tbx-table tbx-cov-table">
    <thead><tr><th>Operator</th>${m.countries.map(cc => `<th>${esc(label(cc))}</th>`).join('')}</tr></thead>
    <tbody>${m.rows.map(r => `<tr><td data-th="Operator"><b>${esc(r.name)}</b></td>${m.countries.map(cc => covCell(r.id, cc, r.cells[cc] || { code: 'NOT_TESTED' })).join('')}</tr>`).join('')}</tbody>
  </table></div>
  <p class="hint">Yangilangan: ${esc(stamp(m.at))}</p>
</section>`;
  }

  // Sinov elementi: umumiy mezonlar + shu operatorning yo'nalishi
  function ltItem(id) {
    const f = ltForm();
    return { op: id, country: state.lt.routes[id] || LT_ROUTE[id] || 'tr', from: f.from, date: f.date, dateTo: f.dateTo || undefined,
      nights: f.nights, adults: f.adults, children: String(f.children || '').replace(/\s+/g, '') || undefined };
  }
  async function ltStart(items) {
    if (ltRunning()) { toast(ERR.busy); return null; }
    const r = await act(() => api('/live-test', { items }));
    if (r) { state.lt.data = Object.assign({}, state.lt.data || {}, { job: r.job }); draw(); ltPoll(); }
    return r;
  }
  // Ish tugaguncha har 2 soniyada holat; tugagach qidiruvlar jurnali ham yangilanadi
  function ltPoll() {
    clearTimeout(state.lt.timer);
    state.lt.timer = setTimeout(async () => {
      state.lt.timer = null;
      try { state.lt.data = await api('/live-test'); } catch (e) { return; }
      if (state.tab === 'operators' && !editing()) draw();
      if (ltRunning()) ltPoll(); else loadOps();
    }, 2000);
  }

  function viewSearchLog(list) {
    const s = state.searches;
    if (!s || !s.length) return '';
    const name = (id) => (list.find(o => o.id === id) || { name: id }).name;
    const sentTxt = (x) => [x.from ? x.from.toUpperCase() + '→' + String(x.country || '').toUpperCase() : String(x.country || '').toUpperCase(),
      x.city || '', x.date + (x.dateTo ? '…' + x.dateTo : ''), x.nights ? x.nights + ' tun' : '', x.adults + '+' + x.children,
      x.hotel ? '«' + x.hotel + '»' : '', x.op ? x.op + ' s.' + x.page : ''].filter(Boolean).join(' · ');
    const rows = s.slice(0, 15).map(e => e.operators.map((o, i) => {
      const st = OUTCOME[o.outcome] || ['wait', o.outcome];
      const k = o.stats;
      const funnel = k ? `${k.pages} s. · ${k.read} → ${k.parsed} → ${k.kept} → ${k.returned != null ? k.returned : o.count}` : (o.source === 'db' ? 'bazadan' : '—');
      const drop = k && k.drop ? Object.keys(k.drop).map(d => (DROP[d] || d) + ' ' + k.drop[d]).join(', ') : '';
      return `<tr>
        ${i === 0 ? `<td data-th="Qidiruv" rowspan="${e.operators.length}"><code>${esc(e.id)}</code><span class="hint tbx-sub">${esc(stamp(e.at).slice(11))} · ${esc(e.scope)}</span><span class="hint tbx-sub">${esc(sentTxt(e.sent))}</span></td>` : ''}
        <td data-th="Operator"><b>${esc(name(o.id))}</b></td>
        <td data-th="Holat"><span class="tbx-status tbx-s-${st[0]}">${esc(st[1])}</span>${codeNote(o)}${partialNote(o)}${detailNote(o)}${o.error && o.outcome !== 'timeout' ? `<span class="hint tbx-sub">${esc(o.error)}</span>` : ''}</td>
        <td data-th="Vaqt" class="num">${(o.ms / 1000).toFixed(1)} s${waitSplit(o)}</td>
        <td data-th="Hisob" class="num">${esc(funnel)}${drop ? `<span class="hint tbx-sub">tushdi: ${esc(drop)}</span>` : ''}${k && k.cut ? `<span class="hint tbx-sub">chegara: ${k.cut} kesildi</span>` : ''}</td>
      </tr>`;
    }).join('')).join('');
    return `
<section class="card tbx-table-card" aria-labelledby="h-searchlog">
  <h1 id="h-searchlog" class="h2">Qidiruvlar jurnali</h1>
  <p class="hint">Oxirgi qidiruvlar (server qayta ishga tushgandan beri). Hisob: sahifalar · operator qaytargan → o'qilgan → filtrdan o'tgan → saytga berilgan.
    «Javob berdi: paket yo'q» — operator muvaffaqiyatli javob berdi; «Yo'nalish moslanmagan» — operatorda bu jo'nash shahri / davlat / kurort yo'q.
    Saytdagi «Yana 50 ta» — ekran sahifasi; operatorning keyingi sahifasi faqat «Operatordan yana yuklash» bilan olinadi (jurnalda <code>s.N</code>).</p>
  <div class="tbx-scroll"><table class="tbx-table"><thead><tr><th>Qidiruv</th><th>Operator</th><th>Holat</th><th class="num">Vaqt</th><th class="num">Hisob</th></tr></thead><tbody>${rows}</tbody></table></div>
</section>`;
  }

  // So'rovlar va limitlar: operator CAPTCHA'ga tushmasligi uchun soatlik limit (CAPTCHA bo'lsa o'zi yarmiga tushadi)
  // Rejali yig'ish: har operator bazasi qanchalik yangi, soatiga nechta qidiruv, oxirgi natija
  const PF_STATUS = { ok: 'paketlar olindi', empty: 'paket yo\'q', no_country: 'bu davlatga sotmaydi', no_departure: 'Toshkentdan uchmaydi',
    verification_required: 'CAPTCHA', timeout: 'javob bermadi', throttled: 'limit', busy: 'band', auth_failed: 'kirib bo\'lmadi' };
  function viewPrefetch(list) {
    const p = state.budget && state.budget.prefetch;
    if (!p) return '';
    const name = (id) => (list.find(o => o.id === id) || { name: id }).name;
    const rows = p.operators.map(o => {
      const l = o.last;
      const lastTxt = l ? `${stamp(l.at).slice(11)} · ${l.country.toUpperCase()} ${l.date.slice(8)}.${l.date.slice(5, 7)} · ${PF_STATUS[l.error || l.status] || (l.error || l.status)}${l.count ? ' (' + l.count + ')' : ''}` : '—';
      const st = o.pausedUntil ? ['off', 'CAPTCHA pauzasi — ' + stamp(o.pausedUntil).slice(11) + ' gacha']
        : o.fresh >= p.plan ? ['ok', 'Baza yangi'] : o.fresh ? ['wait', 'To\'ldirilmoqda'] : ['wait', 'Navbatda'];
      return `<tr>
        <td data-th="Operator"><b>${esc(name(o.id))}</b></td>
        <td data-th="Bazada yangi" class="num">${o.fresh} / ${p.plan}</td>
        <td data-th="Soatiga" class="num">${o.jobsHour} / ${o.perHour}</td>
        <td data-th="Oxirgi">${esc(lastTxt)}${o.skipped.length ? `<span class="hint tbx-sub">sotmaydi: ${esc(o.skipped.join(', ').toUpperCase())}</span>` : ''}</td>
        <td data-th="Holat"><span class="tbx-status tbx-s-${st[0]}">${esc(st[1])}</span></td>
      </tr>`;
    }).join('');
    return `
<section class="card tbx-table-card" aria-labelledby="h-prefetch">
  <h1 id="h-prefetch" class="h2">Bazaga yig'ish</h1>
  <p class="hint">Agentlar operatorlardan asosiy qidiruvlarni (${esc(p.countries.join(', ').toUpperCase())}; bugundan +${esc(p.centers.join(', +'))} kun, ±3 kun; 7 tun; 2 katta)
    limit ichida, bir tekis tortib bazaga yozadi${state.budget.settings && state.budget.settings.quietHours && state.budget.settings.quietHours !== 'off' ? ` (${esc(state.budget.settings.quietHours)} soatlarda, Toshkent vaqti, to'xtaydi)` : ''}.
    Sayt, bot va agentlar avval bazadan oladi — natija yangi bo'lsa operatorga so'rov ketmaydi, eskiroq bo'lsa darhol ko'rsatilib, fonda yangilanadi.
    "Bazada yangi" — ro'yxatdagi ${p.plan} ta qidiruvdan nechtasi oxirgi ${p.targetMin} daqiqada olingan.</p>
  <div class="tbx-scroll"><table class="tbx-table"><thead><tr><th>Operator</th><th class="num">Bazada yangi</th><th class="num">Soatiga (qidiruv)</th><th>Oxirgi yig'ish</th><th>Holat</th></tr></thead><tbody>${rows}</tbody></table></div>
</section>`;
  }

  function viewBudget(list) {
    const b = state.budget;
    if (!b || !b.settings) return '';
    const name = (id) => (list.find(o => o.id === id) || { name: id }).name;
    const rows = b.operators.map(o => {
      const paused = o.pausedUntil && o.pausedUntil > Date.now();
      const full = !paused && (o.hour >= o.limit || (o.dayLimit && o.day >= o.dayLimit));
      const st = paused ? ['off', 'CAPTCHA — ' + stamp(o.pausedUntil).slice(11) + ' gacha pauza']
        : full ? ['wait', 'Limit tugadi — keshdan'] : o.captchasDay ? ['wait', 'Ishlayapti (bugun CAPTCHA bo\'lgan)'] : ['ok', 'Ishlayapti'];
      return `<tr>
        <td data-th="Operator"><b>${esc(name(o.id))}</b></td>
        <td data-th="1 soat" class="num">${o.hour} / ${o.limit}${o.ceiling && o.ceiling !== o.limit ? `<span class="hint tbx-sub">shift ${o.ceiling}</span>` : ''}</td>
        <td data-th="24 soat" class="num">${o.day}${o.dayLimit ? ' / ' + o.dayLimit : ''}</td>
        <td data-th="CAPTCHA (24 soat)" class="num">${o.captchasDay}${o.lastCaptcha ? `<span class="hint tbx-sub">oxirgisi ${esc(stamp(o.lastCaptcha))}</span>` : ''}</td>
        <td data-th="Holat"><span class="tbx-status tbx-s-${st[0]}">${esc(st[1])}</span></td>
        <td class="tbx-actions"><form class="tbx-inline" data-form="opLimit" data-id="${esc(o.id)}">
          <input class="input input-sm" name="limit" type="number" min="${b.settings.min}" max="${b.settings.max}" value="${o.limit}" aria-label="Soatlik limit" style="width:90px">
          <button class="btn btn-sm" type="submit">Saqlash</button></form></td>
      </tr>`;
    }).join('');
    return `
<section class="card tbx-table-card" aria-labelledby="h-budget">
  <h1 id="h-budget" class="h2">So'rovlar va limitlar</h1>
  <p class="hint">Har bir operatorga soatiga ko'pi bilan shuncha so'rov yuboriladi (sukut ${b.settings.base})${b.settings.perDay ? `, sutkasiga — ${b.settings.perDay}` : ''}.
    Operator CAPTCHA so'rasa — limit o'zi yarmiga tushadi (eng kami ${b.settings.min}) va "shift" eslab qolinadi (CAPTCHA kelgan paytdagi limitning 70% i):
    6 soat CAPTCHA'siz o'tsa limit 20% oshadi, lekin shu shiftdan yuqoriga o'zi chiqmaydi; shift 2 kun tinch o'tsa +10% (eng ko'pi ${b.settings.max}).
    Rejali yig'ish va fon yangilash limitning ${Math.round((b.settings.bgShare != null ? b.settings.bgShare : 0.5) * 100)}% idan oshmaydi${b.settings.quietHours && b.settings.quietHours !== 'off' ? ` va ${esc(b.settings.quietHours)} soatlarda (Toshkent) to'xtaydi` : ''}.
    Limit tugasa operator so'ralmaydi — oldingi natijasi ko'rsatiladi.</p>
  ${rows ? `<div class="tbx-scroll"><table class="tbx-table"><thead><tr><th>Operator</th><th class="num">1 soat / limit</th><th class="num">24 soat / limit</th><th class="num">CAPTCHA (24 soat)</th><th>Holat</th><th>Soatlik limit</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : '<p class="tbx-empty muted">Hali so\'rov yuborilmagan (server qayta ishga tushgandan beri).</p>'}
</section>`;
  }

  // Tekshiruv natijasi (dialog tepasidagi xabar, HTML)
  function checkNote(c) {
    if (!c) return '';
    if (c.status === 'ok') return '<b>' + esc(c.name) + ': kirildi ✓</b> Firma qidirganda bu operator uning kabineti orqali qidiriladi.';
    if (c.status === 'failed') return '<b>' + esc(c.name) + ': kirib bo\'lmadi.</b> ' + esc(LINK_ERR[c.error] || c.error);
    return esc(c.name) + ': saqlandi.';
  }

  // Firmaning operator kabinetlari: ulash (login + parol), tekshirish, uzish
  async function showAgencyOps(a, note) {
    if (!state.ops) await loadOps();
    const r = await act(() => api('/agencies/operators?id=' + encodeURIComponent(a.id)));
    if (!r) return;
    const links = r.connections;
    const linked = new Set(links.map(c => c.operatorId));
    const options = (state.ops || []).filter(op => op.enabled).map(op =>
      `<option value="${esc(op.id)}">${esc(op.name)}${op.searchable ? '' : ' — faqat havola'}${linked.has(op.id) ? ' (ulangan — yangilash)' : ''}</option>`).join('');
    dialog(`
      <div class="row-between"><h2 id="dlg-title" class="h2">${esc(a.name)}: operatorlar</h2><button type="button" class="btn btn-sm" data-close>Yopish</button></div>
      <p class="muted">Firmaning <b>o'z</b> kabinet logini va paroli. Qidiruvda shu operator firmaning kabineti orqali qidiriladi (uning shartnoma narxlari),
        natijalar faqat shu firmaga ko'rinadi. Parol shifrlangan holda saqlanadi va bu yerda qayta ko'rsatilmaydi.</p>
      ${note ? `<div class="card tbx-notice">${note}</div>` : ''}
      ${links.length ? `<div class="tbx-scroll"><table class="tbx-table">
        <thead><tr><th>Operator</th><th>Login</th><th>Holat</th><th><span class="sr-only">Amallar</span></th></tr></thead>
        <tbody>${links.map(c => {
          const st = LINK_ST[c.status] || ['past', c.status];
          return `<tr>
            <td data-th="Operator"><b>${esc(c.name)}</b>${c.site ? `<a class="hint tbx-sub" href="${esc(c.site)}" target="_blank" rel="noopener noreferrer">Saytni ochish</a>` : ''}</td>
            <td data-th="Login"><code>${esc(c.login)}</code></td>
            <td data-th="Holat"><span class="tbx-status tbx-s-${st[0]}">${esc(st[1])}</span>${c.error ? `<span class="hint tbx-sub">${esc(LINK_ERR[c.error] || c.error)}</span>` : ''}${c.checkedAt ? `<span class="hint tbx-sub">tekshirildi: ${esc(stamp(c.checkedAt))}</span>` : ''}</td>
            <td class="tbx-actions">
              ${c.searchable ? `<button type="button" class="btn btn-sm" data-do="linkCheck" data-id="${a.id}" data-op="${esc(c.operatorId)}">Tekshirish</button>` : ''}
              <button type="button" class="btn btn-sm tbx-danger" data-do="linkRemove" data-id="${a.id}" data-op="${esc(c.operatorId)}">Uzish</button>
            </td></tr>`;
        }).join('')}</tbody></table></div>` : '<p class="tbx-empty muted">Hali operator ulanmagan.</p>'}
      <h3 class="h2" style="font-size:16px;margin-top:16px">Operator ulash yoki loginni yangilash</h3>
      <form class="tbx-form" data-form="linkOp" data-id="${a.id}" autocomplete="off">
        <label><span class="label">Operator</span><select class="input" name="operatorId" required>${options}</select></label>
        <label><span class="label">Kabinet logini</span><input class="input" name="login" required maxlength="200" autocomplete="off"></label>
        <label><span class="label">Kabinet paroli</span><input class="input" name="password" type="password" maxlength="200" autocomplete="new-password" placeholder="ulangan operatorda bo'sh qoldirsangiz — eski parol qoladi"></label>
        <p class="hint">Saqlangach login operator saytida bir marta tekshiriladi (operator saytiga kirish urinishi yuboriladi).</p>
        <div class="btn-row"><button class="btn btn-dark" type="submit">Saqlash va tekshirish</button></div>
      </form>`, true);
  }

  // ---------- Xavfsizlik (server/security.js) ----------
  const SEC_KIND = {
    scan: 'Skaner (/.env, /wp-admin…)', attack: 'Hujum naqshi (SQL/XSS/traversal)', auth_fail: 'Noto\'g\'ri parol', csrf: 'Boshqa saytdan so\'rov (CSRF)',
    rate_limited: 'Limitga urildi', register_flood: 'Ko\'p ro\'yxatdan o\'tish', honeypot: 'Bot tuzog\'i', not_found: '404', bad_method: 'Noto\'g\'ri metod',
    bad_request: 'Buzuq so\'rov', too_large: 'Juda katta so\'rov', flood: 'So\'rovlar oqimi', ban: 'BLOKLANDI', unban: 'Blokdan chiqarildi', tg_abuse: 'Telegram'
  };
  const AUDIT_ACT = { login: 'Kirish', logout: 'Chiqish' };
  function viewSecurity() {
    const s = state.sec;
    if (!s) return '<section class="card tbx-table-card"><p class="muted">Yuklanmoqda…</p></section>';
    const last = s.last24h || {};
    const kpi = [
      ['Hozir bloklangan', s.activeBans || 0, 'IP manzil'],
      ['Skaner / hujum (24 soat)', (last.scan || 0) + (last.attack || 0), 'darhol bloklanadi'],
      ['Noto\'g\'ri parol (24 soat)', last.auth_fail || 0, '5 ta xato — blok'],
      ['Kuzatuvda', (s.watch || []).length, 'shubhali IP']
    ];
    const bans = (s.bans || []).filter(b => b.active).concat((s.bans || []).filter(b => !b.active).slice(0, 20));
    return `
${s.demo ? '<div class="tbx-banner">Brauzer demosi: xavfsizlik qalqoni faqat serverda (npm start) ishlaydi.</div>' : !s.enabled ? '<div class="tbx-banner">Qalqon o\'chirilgan (.env: SHIELD=off). Yoqish tavsiya etiladi.</div>' : ''}
${viewAdmins()}
${tiles(kpi)}
<section class="card tbx-table-card" aria-labelledby="h-sec">
  <h1 id="h-sec" class="h2">Xavfsizlik qalqoni</h1>
  <p class="hint">Shubhali harakatlar IP'ga ball qo'shadi (10 ball — blok). Blok muddati har safar oshadi: ${esc((s.steps || []).map(m => m >= 1440 ? (m / 1440) + ' kun' : m >= 60 ? (m / 60) + ' soat' : m + ' daq').join(' → '))}.
    Sizning IP: <code>${esc(s.you || '—')}</code> (lokal va SHIELD_ALLOW_IPS dagi IP'lar bloklanmaydi).</p>
  <form class="tbx-grid-form" data-form="ban" autocomplete="off">
    <label><span class="label">IP manzil</span><input class="input input-sm" name="ip" required maxlength="45" placeholder="203.0.113.5"></label>
    <label><span class="label">Muddat</span><select class="input input-sm" name="minutes"><option value="60">1 soat</option><option value="1440" selected>1 kun</option><option value="10080">7 kun</option><option value="525600">1 yil</option></select></label>
    <label><span class="label">Sabab</span><input class="input input-sm" name="reason" maxlength="100" placeholder="qo'lda"></label>
    <button class="btn btn-dark" type="submit">Bloklash</button>
  </form>
</section>
<section class="card tbx-table-card" aria-labelledby="h-bans">
  <h2 id="h-bans" class="h2">Bloklangan IP'lar <span class="count">${s.activeBans || 0}</span></h2>
  ${!bans.length ? '<p class="tbx-empty muted">Hozircha bloklangan IP yo\'q.</p>' : `
  <div class="tbx-scroll"><table class="tbx-table">
    <thead><tr><th>IP</th><th>Holat</th><th>Sabab</th><th class="num">Marta</th><th>Qachongacha</th><th><span class="sr-only">Amallar</span></th></tr></thead>
    <tbody>${bans.map(b => `
      <tr class="${b.active ? '' : 'is-off'}">
        <td data-th="IP"><code>${esc(b.ip)}</code></td>
        <td data-th="Holat"><span class="tbx-status tbx-s-${b.active ? 'off' : 'past'}">${b.active ? 'Bloklangan' : 'Muddati tugagan'}</span>${b.manual ? '<span class="hint tbx-sub">qo\'lda</span>' : ''}</td>
        <td data-th="Sabab">${esc(b.reason || '—')}</td>
        <td data-th="Marta" class="num">${esc(b.strikes)}</td>
        <td data-th="Qachongacha" class="nowrap">${esc(stamp(b.until))}</td>
        <td class="tbx-actions">${b.active ? `<button type="button" class="btn btn-sm" data-do="unban" data-id="${esc(b.ip)}">Blokdan chiqarish</button>` : ''}</td>
      </tr>`).join('')}</tbody>
  </table></div>`}
</section>
${(s.watch || []).length ? `
<section class="card tbx-table-card" aria-labelledby="h-watch">
  <h2 id="h-watch" class="h2">Kuzatuvdagi IP'lar</h2>
  <p class="hint">Ball vaqt o'tishi bilan kamayadi (har 10 daqiqada yarmiga).</p>
  <div class="tbx-scroll"><table class="tbx-table"><thead><tr><th>IP</th><th class="num">Ball (10 dan)</th><th></th></tr></thead>
  <tbody>${s.watch.map(w => `<tr><td data-th="IP"><code>${esc(w.ip)}</code></td><td data-th="Ball" class="num">${esc(w.score)}</td>
    <td class="tbx-actions"><button type="button" class="btn btn-sm tbx-danger" data-do="banIp" data-id="${esc(w.ip)}">Bloklash</button></td></tr>`).join('')}</tbody></table></div>
</section>` : ''}
<section class="card tbx-table-card" aria-labelledby="h-audit">
  <h2 id="h-audit" class="h2">Owner panel jurnali</h2>
  <p class="hint">Kim (IP) qachon kirdi, noto'g'ri parol yozdi va qaysi amalni bajardi (to'lov, firma, bron, tarif…). 180 kun saqlanadi; parollar yozilmaydi.</p>
  ${!(s.audit || []).length ? '<p class="tbx-empty muted">Yozuvlar yo\'q.</p>' : `
  <div class="tbx-scroll"><table class="tbx-table">
    <thead><tr><th>Vaqt</th><th>IP</th><th>Amal</th><th>Yozuv</th><th>Natija</th></tr></thead>
    <tbody>${s.audit.slice(0, 200).map(e => `
      <tr class="${e.ok ? '' : 'is-off'}"><td data-th="Vaqt" class="nowrap">${esc(stamp(e.at))}</td><td data-th="IP"><code>${esc(e.ip)}</code></td>
      <td data-th="Amal">${esc(AUDIT_ACT[e.action] || e.action)}</td><td data-th="Yozuv" class="hint">${esc(e.target || '—')}</td>
      <td data-th="Natija">${e.ok ? 'bajarildi' : '<b>rad etildi</b>'}</td></tr>`).join('')}</tbody>
  </table></div>`}
</section>
<section class="card tbx-table-card" aria-labelledby="h-ev">
  <h2 id="h-ev" class="h2">Oxirgi hodisalar</h2>
  ${!(s.events || []).length ? '<p class="tbx-empty muted">Hodisalar yo\'q.</p>' : `
  <div class="tbx-scroll"><table class="tbx-table">
    <thead><tr><th>Vaqt</th><th>IP</th><th>Hodisa</th><th>Tafsilot</th></tr></thead>
    <tbody>${s.events.slice(0, 120).map(e => `
      <tr><td data-th="Vaqt" class="nowrap">${esc(stamp(e.at))}</td><td data-th="IP"><code>${esc(e.ip)}</code></td>
      <td data-th="Hodisa">${e.kind === 'ban' ? '<b>' + esc(SEC_KIND.ban) + '</b>' : esc(SEC_KIND[e.kind] || e.kind)}</td><td data-th="Tafsilot" class="hint">${esc(e.detail || '')}</td></tr>`).join('')}</tbody>
  </table></div>`}
</section>`;
  }
  // ---------- Admin akkauntlari va 2FA ----------
  // Har admin — o'z logini, paroli va 2FA (Google Authenticator va h.k.). Birinchi akkaunt yaratilgach umumiy
  // ADMIN_PASSWORD bilan kirish yopiladi. Jurnalda har amal kim tomonidan qilingani yoziladi.
  function viewAdmins() {
    const a = state.admins;
    if (!a) return '';
    const me = a.me || '';
    const mine = a.admins.find(x => x.login === me);
    const setup = state.totpSetup;
    return `
<section class="card tbx-table-card" aria-labelledby="h-admins">
  <h1 id="h-admins" class="h2">Admin akkauntlari va 2FA</h1>
  ${!a.admins.length ? '<div class="tbx-banner">Hozir umumiy parol (<code>ADMIN_PASSWORD</code>) bilan kirilyapti. Har bir admin uchun alohida akkaunt yarating — birinchi akkaunt yaratilgach umumiy parol bilan kirish yopiladi.</div>'
    : !mine ? '<div class="tbx-banner">Siz umumiy parol bilan kirgansiz. O\'z akkauntingiz bilan qayta kiring va 2FA ni yoqing.</div>'
    : !mine.totp ? '<div class="tbx-banner">2FA yoqilmagan: parol o\'g\'irlansa, panelga kirib bo\'ladi. Pastdagi «2FA ni yoqish» tugmasini bosing.</div>' : ''}
  ${a.admins.length ? `<div class="tbx-scroll"><table class="tbx-table">
    <thead><tr><th>Login</th><th>2FA</th><th>Holat</th><th>Oxirgi kirish</th><th></th></tr></thead>
    <tbody>${a.admins.map(u => `
      <tr class="${u.disabled ? 'is-off' : ''}"><td data-th="Login"><code>${esc(u.login)}</code>${u.login === me ? ' <span class="hint">(siz)</span>' : ''}</td>
      <td data-th="2FA">${u.totp ? '<span class="tbx-status tbx-s-ok">yoqilgan</span>' : '<span class="tbx-status tbx-s-off">yo\'q</span>'}</td>
      <td data-th="Holat">${u.disabled ? 'o\'chirilgan' : 'faol'}</td>
      <td data-th="Oxirgi kirish" class="nowrap">${u.lastLogin ? esc(stamp(u.lastLogin)) : '—'}</td>
      <td class="tbx-actions">
        ${u.login === me && !u.totp ? '<button type="button" class="btn btn-sm btn-dark" data-do="totpStart">2FA ni yoqish</button>' : ''}
        ${u.totp && u.login !== me ? `<button type="button" class="btn btn-sm" data-do="totpReset" data-id="${u.id}" title="Telefonini yo'qotgan admin: 2FA o'chiriladi, keyin o'zi qayta yoqadi">2FA ni tiklash</button>` : ''}
        <button type="button" class="btn btn-sm" data-do="adminPassword" data-id="${u.id}">Parol</button>
        ${u.login !== me ? `<button type="button" class="btn btn-sm" data-do="adminDisable" data-id="${u.id}" data-off="${u.disabled ? '0' : '1'}">${u.disabled ? 'Yoqish' : 'O\'chirish'}</button>` : ''}
      </td></tr>`).join('')}</tbody>
  </table></div>` : ''}
  ${setup ? `
  <div class="tbx-notice card">
    <p><b>2FA ni yoqish.</b> Telefoningizdagi ilovaga (Google Authenticator, Microsoft Authenticator, 1Password va h.k.) «kalitni qo'lda kiritish» orqali qo'shing:</p>
    <p>Hisob: <code>TezBooking:${esc(me)}</code> · Kalit: <code class="tbx-secret">${esc(setup.secret.replace(/(.{4})/g, '$1 ').trim())}</code> · Turi: vaqt bo'yicha (30 s)</p>
    <p class="hint">Yoki telefonda shu havolani oching: <a href="${esc(setup.uri)}">otpauth havolasi</a>. Kalitni hech kimga bermang.</p>
    <form class="tbx-inline" data-form="totpConfirm" autocomplete="off">
      <label><span class="label">Ilovadagi 6 xonali kod</span><input class="input input-sm" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required></label>
      <button class="btn btn-sm btn-dark" type="submit">Tasdiqlash</button>
    </form>
  </div>` : ''}
  <h2 class="h2" style="font-size:16px;margin-top:14px">Yangi admin</h2>
  <form class="tbx-inline" data-form="adminCreate" autocomplete="off">
    <label><span class="label">Login</span><input class="input input-sm" name="login" required pattern="[A-Za-z0-9._\\-]{3,32}" maxlength="32" autocomplete="off"></label>
    <label><span class="label">Parol (kamida 10 belgi)</span><input class="input input-sm" name="password" type="password" minlength="10" maxlength="128" required autocomplete="new-password"></label>
    <button class="btn btn-sm btn-dark" type="submit">Qo'shish</button>
  </form>
  <p class="hint">Har admin keyin o'z akkaunti bilan kirib, 2FA ni o'zi yoqadi. Akkauntga kira olmay qolinsa — serverda <code>ADMIN_LEGACY_LOGIN=1</code> (vaqtincha) umumiy parol bilan kirishni qaytaradi.</p>
</section>`;
  }
  async function loadSecurity() {
    try { state.admins = await api('/admins'); } catch (err) { if (err.status === 401) { showLogin('Sessiya tugadi, qayta kiring.'); return; } }
    try { state.sec = await api('/security'); }
    catch (err) { if (err.status === 401) { showLogin('Sessiya tugadi, qayta kiring.'); return; } }
    if (state.tab === 'security' && document.getElementById('view') && !editing()) draw();
  }

  // ---------- To'lovlar ----------
  const PAY_REASON = { not_received: 'Pul tushmagan', wrong_amount: 'Summa to\'g\'ri kelmadi', bad_receipt: 'Chek o\'qilmadi', replaced: 'Firma boshqa tarif tanladi' };
  // To'lov rekvizitlari va owner Telegrami
  function viewPaySetup() {
    const d = state.payDetails || {}, chats = state.ownerChats || [];
    return `
<section class="card tbx-table-card" aria-labelledby="h-paycard">
  <h2 id="h-paycard" class="h2">To'lov rekvizitlari</h2>
  <p class="hint tbx-hint">Firma pulni shu yerga o'tkazadi. Bo'sh bo'lsa, firma rekvizitni ko'rmaydi.</p>
  <form class="tbx-grid-form" data-form="payDetails">
    <label><span class="label">Karta yoki hisob raqami</span><input class="input input-sm" name="card" maxlength="60" value="${esc(d.card)}"></label>
    <label><span class="label">Oluvchi</span><input class="input input-sm" name="holder" maxlength="80" value="${esc(d.holder)}"></label>
    <label><span class="label">Izoh</span><input class="input input-sm" name="note" maxlength="300" value="${esc(d.note)}"></label>
    <button class="btn btn-dark" type="submit">Saqlash</button>
  </form>
</section>
<section class="card tbx-table-card" aria-labelledby="h-paytg">
  <h2 id="h-paytg" class="h2">Telegramda tasdiqlash</h2>
  <p class="hint tbx-hint">Ulasangiz, chek Telegramingizga keladi va o'sha yerda tasdiqlaysiz. Ulangan odam to'lovni tasdiqlay oladi, shuning uchun kodni hech kimga bermang.</p>
  ${chats.map(c => `<p>Ulangan: <b>${esc(c.name || c.id)}</b> <button type="button" class="btn btn-sm tbx-danger" data-do="payTgOff" data-id="${esc(c.id)}">Uzish</button></p>`).join('')}
  <button type="button" class="btn btn-dark" data-do="payTg">Telegramni ulash</button>
</section>`;
  }
  function viewPayments() {
    const list = state.payments.filter(p => state.pfilter === 'all' || p.status === state.pfilter);
    const seg = [['pending', 'Kutilmoqda'], ['paid', 'To\'langan'], ['cancelled', 'Bekor qilingan'], ['all', 'Hammasi']];
    return `
<section class="card tbx-table-card" aria-labelledby="h-pay">
  <div class="tbx-toolbar">
    <h1 id="h-pay" class="h2">To'lovlar <span class="count">${list.length}</span></h1>
    <div class="seg" role="group" aria-label="Holat">${seg.map(([v, l]) => `<button type="button" data-do="pfilter" data-id="${v}" aria-pressed="${state.pfilter === v}">${l}</button>`).join('')}</div>
  </div>
  ${state.stats && state.stats.paymentMode !== 'demo' ? '<p class="hint tbx-hint">Firma tarif tanlab, pul o\'tkazadi va chek rasmini yuboradi. Chekni oching, pul hisobingizga tushganini bankdan tekshiring, keyin "Tasdiqlash"ni bosing. Chekning o\'zi pul tushganini isbotlamaydi.</p>' : ''}
  ${!list.length ? '<p class="tbx-empty muted">Bu ro\'yxatda to\'lov yo\'q.</p>' : `
  <div class="tbx-scroll"><table class="tbx-table">
    <thead><tr><th>Sana</th><th>Firma</th><th>Tarif</th><th class="num">Summa</th><th>Chek</th><th>Holat</th><th>Davr</th><th><span class="sr-only">Amallar</span></th></tr></thead>
    <tbody>${list.map(p => {
      const st = PAY_STATUS[p.status] || ['past', p.status];
      return `
      <tr class="${p.status === 'cancelled' ? 'is-off' : ''}">
        <td data-th="Sana" class="nowrap">${esc(stamp(p.at))}</td>
        <td data-th="Firma"><b>${esc(p.agency)}</b><span class="hint tbx-sub">${esc(p.login)}</span></td>
        <td data-th="Tarif">${esc(tariffName(p.months))}</td>
        <td data-th="Summa" class="num nowrap">${esc(payAmt(p))}</td>
        <td data-th="Chek">${p.receipt ? `<button type="button" class="btn btn-sm" data-do="showReceipt" data-id="${p.id}">Chekni ko'rish</button><span class="hint tbx-sub">${esc(stamp(p.receiptAt))}</span>` : p.note === 'admin' ? '<span class="hint">owner bergan</span>' : p.status === 'pending' ? '<span class="hint">hali yuborilmagan</span>' : '—'}</td>
        <td data-th="Holat"><span class="tbx-status tbx-s-${st[0]}">${esc(st[1])}</span>${PAY_REASON[p.reason] ? `<span class="hint tbx-sub">${esc(PAY_REASON[p.reason])}</span>` : ''}${p.by === 'telegram' ? '<span class="hint tbx-sub">Telegramda</span>' : ''}</td>
        <td data-th="Davr" class="nowrap">${p.from ? esc(dateOf(p.from) + ' – ' + dateOf(p.to)) : '—'}</td>
        <td class="tbx-actions">${p.status === 'pending' ? `
          <button type="button" class="btn btn-sm btn-dark" data-do="confirmPay" data-id="${p.id}">Tasdiqlash</button>
          <button type="button" class="btn btn-sm tbx-danger" data-do="cancelPay" data-id="${p.id}">Rad etish</button>` : ''}
        </td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>`}
</section>` + viewPaySetup();
  }

  // ---------- Tariflar ----------
  function viewTariffs() {
    return `
<section aria-labelledby="h-tar">
  <h1 id="h-tar" class="h2">Tariflar</h1>
  <p class="hint tbx-hint">Narxlar dollarda (yonida — Markaziy bank kursi bo'yicha so'mda). Tur firmalar saytda shu tariflarni ko'radi. O'chirilgan tarif saytda ko'rinmaydi.</p>
  <div class="tbx-tariffs">${state.tariffs.map(t => `
    <form class="card tbx-tariff" data-form="tariff" data-id="${t.id}">
      <h2 class="h2">${esc(tariffName(t.months))}</h2>
      <label><span class="label">Narx ($)</span><input class="input" name="price" type="number" min="0" max="100000" step="1" value="${t.price}" required></label>
      <span class="hint">${esc(usd(t.price))} · oyiga ${esc(usd1(Math.round(t.price / t.months)))}</span>
      <label class="check"><input type="checkbox" name="active"${t.active ? ' checked' : ''}><span>Saytda ko'rinadi</span></label>
      <button class="btn btn-dark" type="submit">Saqlash</button>
    </form>`).join('')}
  </div>
</section>`;
  }

  // ---------- Bronlar ----------
  function filteredBookings() {
    const q = state.bq.trim().toLowerCase();
    return state.bookings.filter(b =>
      (state.bstatus === 'all' || (state.bstatus === 'cancelled') === (b.status === 'cancelled')) &&
      (!state.bproduct || b.product === state.bproduct) &&
      (!q || (b.title + ' ' + b.op + ' ' + b.key + ' ' + (b.agency || '') + ' ' + (b.ref || '')).toLowerCase().indexOf(q) >= 0));
  }
  function viewBookings() {
    const list = filteredBookings();
    const seg = [['active', 'Faol'], ['cancelled', 'Bekor qilingan'], ['all', 'Hammasi']];
    return `
<section class="card tbx-table-card" aria-labelledby="h-bookings">
  <div class="tbx-toolbar">
    <h1 id="h-bookings" class="h2">Bronlar <span class="count">${list.length}</span></h1>
    <input id="bq" class="input input-sm tbx-search" type="search" placeholder="Qidirish: nomi, firma, operator…" value="${esc(state.bq)}" aria-label="Bronlarni qidirish">
    <div class="seg" role="group" aria-label="Holat">${seg.map(([v, l]) => `<button type="button" data-do="bstatus" data-id="${v}" aria-pressed="${state.bstatus === v}">${l}</button>`).join('')}</div>
    <select id="bproduct" class="input input-sm tbx-select" aria-label="Turi">
      <option value="">Barcha turlar</option>
      ${Object.keys(PRODUCT).map(p => `<option value="${p}"${state.bproduct === p ? ' selected' : ''}>${PRODUCT[p]}</option>`).join('')}
    </select>
    <button type="button" class="btn btn-sm" data-do="csv">CSV yuklab olish</button>
  </div>
  ${!list.length ? `<p class="tbx-empty muted">${state.bookings.length ? 'Filtrga mos bron topilmadi.' : 'Hali bronlar yo\'q. Saytda bron qilinganda shu yerda ko\'rinadi.'}</p>` : `
  <div class="tbx-scroll"><table class="tbx-table">
    <thead><tr><th>Yaratilgan</th><th>Firma</th><th>Turi</th><th>Nomi</th><th>Band kunlar</th><th class="num">Narx</th><th>Holat</th><th><span class="sr-only">Amallar</span></th></tr></thead>
    <tbody>${list.map(b => {
      const off = b.status === 'cancelled';
      const now = !off && b.from && b.from <= state.today && b.to >= state.today;
      const past = !off && b.to && b.to < state.today;
      // 'requested' — firma TezBooking'da bron so'rovi qoldirgan; 'confirmed' — operator tasdiqlagani owner belgilagan
      const st = off ? ['off', 'Bekor qilingan'] : b.status === 'requested' ? ['wait', 'Bron so\'rovi'] : now ? ['wait', 'Safarda'] : past ? ['past', 'Yakunlangan'] : ['ok', 'Tasdiqlangan'];
      return `
      <tr class="${off ? 'is-off' : ''}">
        <td data-th="Yaratilgan" class="nowrap">${esc(stamp(b.at))}</td>
        <td data-th="Firma">${esc(b.agency || '—')}</td>
        <td data-th="Turi"><span class="tbx-chip tbx-p-${esc(b.product)}">${esc(PRODUCT[b.product] || b.product)}</span></td>
        <td data-th="Nomi"><b>${esc(b.title)}</b><span class="hint tbx-sub">${esc(b.op)}</span></td>
        <td data-th="Band kunlar" class="nowrap">${esc(range(b))}</td>
        <td data-th="Narx" class="num">${esc(usd(b.price))}${b.priceChecked ? '' : '<span class="hint tbx-sub" title="Narx brauzerdan kelgan, server qidiruvi bilan tekshirilmagan">tekshirilmagan</span>'}</td>
        <td data-th="Holat"><span class="tbx-status tbx-s-${st[0]}">${esc(st[1])}</span></td>
        <td class="tbx-actions">
          <button type="button" class="btn btn-sm" data-do="history" data-id="${esc(b.id)}">Tarix (${b.events})</button>
          ${!off && b.status === 'requested' ? `<button type="button" class="btn btn-sm" data-do="confirmBooking" data-id="${esc(b.id)}" title="Operator bronni tasdiqladi">Tasdiqlash</button>` : ''}
          ${off
            ? `<button type="button" class="btn btn-sm" data-do="restore" data-id="${esc(b.id)}">Tiklash</button>`
            : `<button type="button" class="btn btn-sm tbx-danger" data-do="cancelBooking" data-id="${esc(b.id)}">Bekor qilish</button>`}
        </td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>`}
</section>`;
  }

  // ---------- Agentlar (Main Agent, navbat, ishchilar, operatorlar) ----------
  const badge = (map, v) => { const s = map[v] || ['past', String(v || '—').replace(/_/g, ' ')]; return `<span class="tbx-status tbx-s-${s[0]}">${esc(s[1])}</span>`; };
  function viewAgents() {
    const g = state.ag;
    if (!g.data) return g.error
      ? `<section class="card tbx-table-card"><h1 class="h2">Agentlar</h1><p class="muted">${esc(g.error)}</p></section>`
      : '<p class="muted">Yuklanmoqda…</p>';
    const d = g.data, ov = d.overview || {}, sites = ov.websites || {}, tk = ov.tasks || {};
    const ast = d.main.agentStatus || {}, wc = d.main.workerCounts || {}, set = d.settings || {};
    const tasks = d.tasks || [], openAlerts = (d.alerts || []).filter(a => a.status === 'open');
    const oq = g.oq.trim().toLowerCase();
    const sites2 = (d.websites || []).filter(s => !oq || (s.name + ' ' + s.url).toLowerCase().indexOf(oq) >= 0);
    const minDate = state.today || new Date().toISOString().slice(0, 10);
    return `
<section aria-labelledby="h-agst">
  <h1 id="h-agst" class="h2">Agentlar</h1>
  <p class="hint tbx-hint">Main Agent topshiriqni tahlil qiladi, navbatga qo'yadi va ulangan operatorlarning ishchilariga (worker) tarqatadi. Natijalar shu yerda solishtiriladi.</p>
  ${tiles([
    ['Main Agent', ast.parser === 'llm' ? 'AI' : 'Faol', ast.parser === 'llm' ? 'AI tahlilchi (' + (ast.llmProvider || 'llm') + ')' : 'qoidaviy tahlilchi'],
    ['Ishchilar (adapter)', ast.adaptersRegistered || 0, (wc.running || 0) + ' tasi hozir ishlamoqda'],
    ['Ulangan operatorlar', (sites.verified || 0) + ' / ' + (sites.configured || 0), (sites.enabled || 0) + ' tasi yoqilgan'],
    ['Faol vazifalar', tk.active || 0, (tk.completed || 0) + ' yakunlangan · ' + (tk.failed || 0) + ' xato'],
    ['Ogohlantirishlar', openAlerts.length, openAlerts.length ? 'ko\'rib chiqish kerak' : 'hammasi joyida']
  ])}
  ${!ast.adaptersRegistered ? '<div class="card tbx-notice"><b>Hozircha birorta ishchi (adapter) o\'rnatilmagan.</b> Topshiriqlar saqlanadi, lekin operatorlarga yuborilmaydi ("Mos operator yo\'q"). Sinab ko\'rish uchun: <code>npm run demo</code> — taqlidiy ishchi bilan.</div>' : ''}
</section>

<section class="card tbx-table-card" aria-labelledby="h-agcmd">
  <h2 id="h-agcmd" class="h2">Agentga topshiriq</h2>
  <p class="hint">Oddiy so'z bilan yozing (o'zbek, rus yoki ingliz tilida). Ma'lumot yetishmasa, agent aniqlashtiruvchi savol beradi.</p>
  <form class="tbx-form" data-form="agcmd">
    <textarea id="ag-cmd" class="input tbx-textarea" name="command" rows="3" maxlength="4000" required placeholder="Masalan: Antalyaga 15-dekabr 7 kecha 2 kishi hammasi kiritilgan 2000 dollargacha">${esc(g.draft)}</textarea>
    <div class="btn-row"><button class="btn btn-dark" type="submit">Agentga yuborish</button></div>
  </form>
  ${g.clarify ? `<div class="card tbx-notice"><b>Agent aniqlashtirishni so'radi:</b><ul class="tbx-ask">${(g.clarify.missing || []).map(f => `<li>${esc(ASK[f] || f)}</li>`).join('')}</ul><span class="hint">Matnni to'ldirib, qayta yuboring.</span></div>` : ''}
  <details class="tbx-details">
    <summary>Aniq parametrlar bilan topshiriq</summary>
    <form class="tbx-grid-form" data-form="agsearch" autocomplete="off">
      <label><span class="label">Shahar / kurort *</span><input class="input input-sm" name="destination" required maxlength="120" placeholder="Antalya"></label>
      <label><span class="label">Davlat *</span><select class="input input-sm" name="country" required><option value="">Tanlang</option>${COUNTRY_OPTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
      <label><span class="label">Uchish sanasi *</span><input class="input input-sm" type="date" name="date" min="${esc(minDate)}" required></label>
      <label><span class="label">Kechalar *</span><input class="input input-sm" type="number" name="nights" min="1" max="30" value="7" required></label>
      <label><span class="label">Kattalar *</span><input class="input input-sm" type="number" name="adults" min="1" max="8" value="2" required></label>
      <label><span class="label">Bolalar yoshi</span><input class="input input-sm" name="childrenAges" placeholder="masalan: 5, 9" pattern="\\s*(\\d{1,2}\\s*(,\\s*\\d{1,2}\\s*){0,3})?"></label>
      <label><span class="label">Byudjet (jami)</span><input class="input input-sm" type="number" name="budget" min="1" placeholder="ixtiyoriy"></label>
      <label><span class="label">Valyuta</span><select class="input input-sm" name="currency"><option>USD</option><option>EUR</option><option>UZS</option></select></label>
      <label><span class="label">Qayerdan</span><select class="input input-sm" name="departureAirport"><option value="">Toshkent (sukut)</option>${FROM_OPTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
      <label><span class="label">Ovqatlanish</span><select class="input input-sm" name="mealPlan"><option value="">Farqi yo'q</option>${Object.keys(MEAL_UZ).map(k => `<option value="${k}">${k} — ${MEAL_UZ[k]}</option>`).join('')}</select></label>
      <label><span class="label">Yulduz (kamida)</span><select class="input input-sm" name="hotelStars"><option value="">Farqi yo'q</option><option>3</option><option>4</option><option>5</option></select></label>
      <label><span class="label">Mehmonxona</span><input class="input input-sm" name="hotelName" maxlength="80" placeholder="ixtiyoriy: Camia Resort"></label>
      <button class="btn btn-dark" type="submit">Navbatga qo'yish</button>
    </form>
  </details>
</section>

<section class="card tbx-table-card" aria-labelledby="h-agtasks">
  <div class="tbx-toolbar"><h2 id="h-agtasks" class="h2">Vazifalar <span class="count">${tasks.length}</span></h2></div>
  ${!tasks.length ? '<p class="tbx-empty muted">Hali vazifalar yo\'q. Yuqorida agentga topshiriq bering.</p>' : `
  <div class="tbx-scroll"><table class="tbx-table">
    <thead><tr><th>Yaratilgan</th><th>Topshiriq</th><th>Holat</th><th>Jarayon</th><th class="num">Takliflar</th><th><span class="sr-only">Amallar</span></th></tr></thead>
    <tbody>${tasks.map(t => {
      const pct = Math.max(0, Math.min(100, t.progressPercent || 0));
      const live = ['queued', 'running', 'blocked'].indexOf(t.status) >= 0;
      return `
      <tr class="${t.status === 'cancelled' ? 'is-off' : ''}">
        <td data-th="Yaratilgan" class="nowrap">${esc(stamp(t.createdAt))}</td>
        <td data-th="Topshiriq"><b>${esc(t.command || '—')}</b>${t.errorCode ? `<span class="hint tbx-sub">${esc(t.errorCode)}</span>` : ''}</td>
        <td data-th="Holat">${badge(TASK_ST, t.status)}</td>
        <td data-th="Jarayon"><span class="tbx-bar" title="${pct}%"><i style="width:${pct}%"></i></span><span class="hint tbx-sub">${t.completedWorkers || 0}/${t.totalWorkers || 0} ishchi${t.failedWorkers ? ' · ' + t.failedWorkers + ' xato' : ''}</span></td>
        <td data-th="Takliflar" class="num">${t.offersFound || 0}</td>
        <td class="tbx-actions">
          <button type="button" class="btn btn-sm" data-do="agOffers" data-id="${esc(t.id)}">Natijalar</button>
          ${live ? `<button type="button" class="btn btn-sm tbx-danger" data-do="agCancel" data-id="${esc(t.id)}">To'xtatish</button>` : ''}
        </td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>`}
</section>

<section class="card tbx-table-card" aria-labelledby="h-agops">
  <div class="tbx-toolbar">
    <h2 id="h-agops" class="h2">Operatorlar <span class="count">${sites2.length}</span></h2>
    <input id="ag-oq" class="input input-sm tbx-search" type="search" placeholder="Qidirish: nomi, manzil…" value="${esc(g.oq)}" aria-label="Operatorlarni qidirish">
    <button type="button" class="btn btn-sm" data-do="agAddSite">+ Operator qo'shish</button>
  </div>
  <p class="hint tbx-hint">Agent faqat <b>yoqilgan</b>, <b>tasdiqlangan</b> va ishchisi o'rnatilgan operatorlarga topshiriq yuboradi.
    "Oxirgi agent topshirig'i" — shu bo'limdan berilgan topshiriq oxirgi marta muvaffaqiyatli tugagan vaqt. Saytdagi qidiruvlar va bazaga
    yig'ish bu yerda hisoblanmaydi — ular <b>Operatorlar → Bazaga yig'ish / So'rovlar va limitlar</b> bo'limida.</p>
  <div class="tbx-scroll"><table class="tbx-table">
    <thead><tr><th>Operator</th><th>Integratsiya</th><th>Ishchi</th><th>Kabinet</th><th>Oxirgi agent topshirig'i</th><th>Yoqilgan</th></tr></thead>
    <tbody>${sites2.map(s => `
      <tr class="${s.enabled ? '' : 'is-off'}">
        <td data-th="Operator"><b>${esc(s.name)}</b><span class="hint tbx-sub">${esc(s.url)}</span></td>
        <td data-th="Integratsiya">${badge(INT_ST, s.integrationStatus)}</td>
        <td data-th="Ishchi">${badge(WORK_ST, s.workerStatus)}</td>
        <td data-th="Kabinet">${badge(AUTH_ST, s.authStatus || 'not_configured')}${s.lastSuccessfulLogin ? `<span class="hint tbx-sub">${esc(stamp(s.lastSuccessfulLogin))}</span>` : ''}</td>
        <td data-th="Oxirgi agent topshirig'i" class="nowrap">${esc(stamp(s.lastSuccessfulSearch))}</td>
        <td data-th="Yoqilgan"><label class="tbx-switch"><input type="checkbox" data-site="${esc(s.id)}"${s.enabled ? ' checked' : ''} aria-label="${esc(s.name)} yoqilgan"><span></span></label></td>
      </tr>`).join('')}</tbody>
  </table></div>
</section>

<div class="tbx-two">
  <section class="card tbx-table-card" aria-labelledby="h-agset">
    <h2 id="h-agset" class="h2">Sozlamalar</h2>
    <p class="hint">Navbat cheklovlari — bir vaqtda nechta ishchi ishlaydi, qayta urinishlar va kutish vaqti.</p>
    <form class="tbx-grid-form" data-form="agsettings">
      <label><span class="label">Jami parallel ishchilar</span><input class="input input-sm" type="number" name="workerConcurrency" min="1" max="50" value="${esc(set.worker_concurrency)}" required></label>
      <label><span class="label">Bitta operatorga</span><input class="input input-sm" type="number" name="perOperatorConcurrency" min="1" max="10" value="${esc(set.per_operator_concurrency)}" required></label>
      <label><span class="label">Qayta urinishlar</span><input class="input input-sm" type="number" name="retryLimit" min="0" max="5" value="${esc(set.retry_limit)}" required></label>
      <label><span class="label">Kutish vaqti (soniya)</span><input class="input input-sm" type="number" name="searchTimeoutSeconds" min="5" max="300" value="${esc(set.search_timeout_seconds)}" required></label>
      <label><span class="label">Saqlash muddati (kun)</span><input class="input input-sm" type="number" name="retentionDays" min="1" max="365" value="${esc(set.retention_days)}" required></label>
      <button class="btn btn-dark" type="submit">Saqlash</button>
    </form>
  </section>
  <section class="card tbx-table-card" aria-labelledby="h-agal">
    <h2 id="h-agal" class="h2">Ogohlantirishlar <span class="count">${openAlerts.length}</span></h2>
    ${!(d.alerts || []).length ? '<p class="tbx-empty muted">Ogohlantirishlar yo\'q.</p>' : `
    <ul class="tbx-list">${(d.alerts || []).slice(0, 20).map(a => `
      <li class="${a.status === 'open' ? '' : 'is-off'}"><div><b>${esc(a.message)}</b><span class="hint tbx-sub">${esc(String(a.type || '').replace(/_/g, ' '))} · ${esc(stamp(a.createdAt))}</span></div>
        ${a.status === 'open' ? `<button type="button" class="btn btn-sm" data-do="agResolve" data-id="${esc(a.id)}">Hal qilindi</button>` : '<span class="tbx-status tbx-s-ok">Hal qilingan</span>'}</li>`).join('')}</ul>`}
  </section>
</div>

<section class="card tbx-table-card" aria-labelledby="h-aglog">
  <h2 id="h-aglog" class="h2">Ishchilar jurnali</h2>
  ${!(d.logs || []).length ? '<p class="tbx-empty muted">Hali yozuvlar yo\'q — vazifa bajarilganda shu yerda ko\'rinadi.</p>' : `
  <div class="tbx-scroll"><table class="tbx-table">
    <thead><tr><th>Vaqt</th><th>Operator</th><th>Hodisa</th><th>Holat</th><th class="num">Urinish</th><th>Tafsilot</th></tr></thead>
    <tbody>${d.logs.slice(0, 30).map(l => `
      <tr>
        <td data-th="Vaqt" class="nowrap">${esc(stamp(l.at))}</td>
        <td data-th="Operator"><b>${esc(l.website)}</b></td>
        <td data-th="Hodisa">${esc(LOG_EV[l.eventType] || String(l.eventType || 'status').replace(/_/g, ' '))}</td>
        <td data-th="Holat">${badge(TASK_ST, l.status)}</td>
        <td data-th="Urinish" class="num">${l.attempts || 0}</td>
        <td data-th="Tafsilot">${esc(l.errorCode || '')}${l.message ? `<span class="hint tbx-sub">${esc(l.message)}</span>` : ''}</td>
      </tr>`).join('')}</tbody>
  </table></div>`}
</section>`;
  }

  async function showOffers(task) {
    dialog(`<h2 id="dlg-title" class="h2">Natijalar</h2><p class="muted">${esc(task.command || '')}</p><p class="muted">Yuklanmoqda…</p>`, true);
    const r = await act(() => agentApi('/searches/' + encodeURIComponent(task.id) + '/offers'));
    if (!r) return;
    const rows = [].concat(...(r.comparison || []).map(gr => (gr.offers || []).map(o => Object.assign({ identity: gr.identityVerified }, o))))
      .sort((a, b) => a.totalPrice - b.totalPrice);
    const SHOW = 300;
    const ops = new Set(rows.map(o => o.operatorName)).size;
    const dmy = (iso) => /^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.' + iso.slice(0, 4) : '';
    const safeUrl = (u) => /^https?:\/\//i.test(u || '') ? u : '';
    // Topshiriq o'zi bitta mehmonxona bo'yicha bo'lmasa — har bir mehmonxona uchun "barcha agentlar" qidiruvi tugmasi
    const focusOk = !!(task.parameters && task.parameters.country && !task.parameters.hotelName);
    dialog(`
      <div class="row-between"><h2 id="dlg-title" class="h2">Natijalar</h2><button type="button" class="btn btn-sm" data-close>Yopish</button></div>
      <p class="muted">${esc(task.command || '')} · ${badge(TASK_ST, task.status)}</p>
      ${!rows.length ? `<p class="muted">${task.status === 'blocked' ? 'Mos (yoqilgan va tasdiqlangan) operator ishchisi yo\'q — topshiriq hech qayerga yuborilmadi.' : ['queued', 'running'].indexOf(task.status) >= 0 ? 'Ishchilar operatorlardan qidirmoqda…' : 'Takliflar topilmadi. Sababi "Ishchilar jurnali"da: operator bu davlatga sotmaydi, shu kunga tur yo\'q yoki kurort/filtrga mos kelmadi.'}</p>` : `
      <p class="hint">${rows.length} ta taklif · ${ops} ta operator · eng arzoni ${esc(group(rows[0].totalPrice))} ${esc(rows[0].currency)}. Sana ±3 kun oralig'ida qidirildi (saytdagidek). Narxlar — operatorning ochiq qidiruv sahifasidan (netto, butun guruh uchun); bron paytida operator tasdiqlaydi.</p>
      <div class="tbx-scroll"><table class="tbx-table">
        <thead><tr><th>Mehmonxona</th><th>Operator</th><th>Sana</th><th>Ovqat / xona</th><th class="num">Narx</th><th>Mavjudlik</th></tr></thead>
        <tbody>${rows.slice(0, SHOW).map(o => {
          const x = o.offer || {};
          const url = safeUrl(o.sourceUrl);
          return `<tr>
          <td data-th="Mehmonxona"><b>${esc(o.hotelName)}</b>${x.hotelStars ? ' <span class="hint">' + '★'.repeat(x.hotelStars) + '</span>' : ''}${x.hotelLocation ? `<span class="hint tbx-sub">${esc(x.hotelLocation)}</span>` : ''}${focusOk ? `<button type="button" class="btn-link tbx-sub" data-do="agHotel" data-id="${esc(task.id)}" data-hotel="${esc(o.hotelName)}" title="Barcha agentlar faqat shu mehmonxonaning turlarini qidiradi">Shu mehmonxona: barcha agentlar</button>` : ''}</td>
          <td data-th="Operator" class="nowrap">${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(o.operatorName)} ↗</a>` : esc(o.operatorName)}</td>
          <td data-th="Sana" class="nowrap">${esc(dmy(x.checkIn))}${x.nights ? ' · ' + esc(x.nights) + ' kecha' : ''}${x.departure ? `<span class="hint tbx-sub">✈ ${esc(x.departure)}</span>` : ''}</td>
          <td data-th="Ovqat / xona">${x.mealPlan && x.mealPlan !== 'unknown' ? `<b>${esc(x.mealPlan)}</b> <span class="hint">${esc(MEAL_UZ[x.mealPlan] || '')}</span>` : '—'}${x.roomType ? `<span class="hint tbx-sub">${esc(x.roomType)}</span>` : ''}</td>
          <td data-th="Narx" class="num nowrap"><b>${esc(group(o.totalPrice))} ${esc(o.currency)}</b>${x.gds ? '<span class="hint tbx-sub">GDS reys</span>' : ''}</td>
          <td data-th="Mavjudlik">${badge(AVAIL, o.availability)}</td></tr>`;
        }).join('')}</tbody>
      </table></div>
      ${rows.length > SHOW ? `<p class="hint">Eng arzon ${SHOW} tasi ko'rsatildi (jami ${rows.length}).</p>` : ''}`}`, true);
  }

  // ---------- Oyna va xabar ----------
  function dialog(html, wide) {
    const dlg = document.getElementById('dlg');
    dlg.classList.toggle('is-wide', !!wide);
    document.getElementById('dlg-body').innerHTML = html;
    if (!dlg.open) dlg.showModal();
    return dlg;
  }
  let toastTimer = 0;
  function toast(text, bad) {
    const el = document.getElementById('toast'); if (!el) return;
    el.textContent = text;
    el.className = 'tbx-toast show' + (bad ? ' bad' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'tbx-toast'; }, 4000);
  }
  // Login va parolni bir marta ko'rsatish (keyin tiklab bo'lmaydi — faqat yangisini yaratish mumkin)
  function showCredentials(title, a, password) {
    const text = 'TezBooking\nSayt: ' + location.origin + '/\nLogin: ' + a.login + '\nParol: ' + password;
    dialog(`
      <h2 id="dlg-title" class="h2">${esc(title)}</h2>
      <p class="muted">${esc(a.name)} uchun kirish ma'lumotlari. <b>Parol faqat hozir ko'rinadi</b> — nusxa olib, firmaga yuboring.</p>
      <dl class="tbx-cred"><dt>Login</dt><dd><code>${esc(a.login)}</code></dd><dt>Parol</dt><dd><code>${esc(password)}</code></dd></dl>
      <div class="btn-row"><button type="button" class="btn btn-dark" id="copy-cred">Nusxa olish</button><button type="button" class="btn" data-close>Yopish</button></div>`);
    document.getElementById('copy-cred').addEventListener('click', (e) => {
      const done = () => { e.target.textContent = 'Nusxa olindi ✓'; };
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, () => toast('Nusxa olib bo\'lmadi — qo\'lda ko\'chiring.', true));
    });
  }

  // Firmaga parol berish: owner o'zi yozadi (bir marta beriladi, o'zgarmaydi). Firma kirgan qurilmalari sukut bo'yicha kirgan holda qoladi.
  function showSetPassword(a) {
    dialog(`
      <h2 id="dlg-title" class="h2">Parol berish</h2>
      <p class="muted">${esc(a.name)} (<code>${esc(a.login)}</code>) uchun kirish paroli. O'zingiz yozing — u siz o'zgartirmaguncha o'zgarmaydi.
        Firma bir marta kirsa, "Chiqish" bosmaguncha saytda kirgan holda qoladi.</p>
      <form id="setpw-form" class="tbx-form" novalidate>
        <label><span class="label">Yangi parol</span><input class="input" name="password" minlength="8" maxlength="64" autocomplete="off" placeholder="kamida 8 belgi; bo'sh — avtomatik"></label>
        <label style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="signOut"> Firmani hamma qurilmalardan chiqarish (parol begona qo'lga tushgan bo'lsa)</label>
        <p class="tbx-error" id="setpw-err" hidden></p>
        <div class="btn-row"><button type="submit" class="btn btn-dark">Saqlash</button><button type="button" class="btn" data-close>Bekor qilish</button></div>
      </form>`);
    const form = document.getElementById('setpw-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const password = form.password.value.trim();
      const err = document.getElementById('setpw-err');
      if (password && password.length < 8) { err.textContent = 'Parol kamida 8 belgi bo\'lsin.'; err.hidden = false; return; }
      const r = await act(() => api('/agencies/reset', { id: a.id, password, signOut: form.signOut.checked }));
      if (r) showCredentials('Parol saqlandi', a, r.password);
    });
    form.password.focus();
  }

  // Admin akkauntiga tegadigan amal: amalni bajarayotgan admin o'z parolini (2FA bo'lsa kodini ham) qayta kiritadi.
  // newPassword — yangi parol maydoni ham chiqadi. run(maydonlar) — API chaqiruvi; muvaffaqiyatda done(javob).
  function askConfirm({ title, text, newPassword, run, done }) {
    const list = state.admins || { admins: [] };
    const mine = list.admins.find(x => x.login === list.me);
    dialog(`
      <h2 id="dlg-title" class="h2">${esc(title)}</h2>
      <p class="muted">${esc(text)}</p>
      <form id="confirm-form" class="tbx-form">
        ${newPassword ? '<label><span class="label">Yangi parol (kamida 10 belgi)</span><input class="input" name="password" type="password" minlength="10" maxlength="128" required autocomplete="new-password"></label>' : ''}
        <label><span class="label">${mine ? 'Sizning joriy parolingiz' : 'Umumiy parol (ADMIN_PASSWORD)'}</span><input class="input" name="confirmPassword" type="password" maxlength="256" required autocomplete="current-password"></label>
        ${mine && mine.totp ? '<label><span class="label">Ilovadagi 6 xonali 2FA kodi</span><input class="input" name="confirmCode" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code"></label>' : ''}
        <p class="tbx-error" id="confirm-err" hidden></p>
        <div class="btn-row"><button type="submit" class="btn btn-dark">Tasdiqlash</button><button type="button" class="btn" data-close>Bekor qilish</button></div>
      </form>`);
    const form = document.getElementById('confirm-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submit = form.querySelector('[type=submit]');
      const err = document.getElementById('confirm-err');
      submit.disabled = true;
      try {
        const r = await run(Object.fromEntries(new FormData(form)));
        document.getElementById('dlg').close();
        done(r);
      } catch (x) {
        if (x.status === 401) { showLogin('Sessiya tugadi, qayta kiring.'); return; }
        err.textContent = ERR[x.code] || 'Bajarib bo\'lmadi: ' + (x.code || x.message);
        err.hidden = false;
        submit.disabled = false;
      }
    });
    form.querySelector('input').focus();
  }
  const setAdmins = (r) => { state.admins = Object.assign({}, state.admins, { admins: r.admins }); draw(); };

  async function showHistory(b) {
    dialog(`<h2 id="dlg-title" class="h2">Bron tarixi</h2><p class="muted">${esc(b.title)} · ${esc(range(b))}</p><p class="muted">Yuklanmoqda…</p>`);
    const r = await act(() => api('/history?id=' + encodeURIComponent(b.id)));
    if (!r) return;
    dialog(`
      <div class="row-between"><h2 id="dlg-title" class="h2">Bron tarixi</h2><button type="button" class="btn btn-sm" data-close>Yopish</button></div>
      <p class="muted">${esc(b.title)} · ${esc(b.op)} · ${esc(range(b))}${b.agency ? ' · ' + esc(b.agency) : ''}</p>
      <ol class="tbx-events">${r.events.map(ev => {
        const extra = ev.payload ? [ev.payload.agency, BY[ev.payload.by] || ev.payload.by, BY[ev.payload.source] || ev.payload.source].filter(Boolean).join(' · ') : '';
        return `<li><b>${esc(EVENT[ev.type] || ev.type)}</b> <span class="muted">${esc(stamp(ev.at))}</span>${extra ? `<span class="hint"> · ${esc(extra)}</span>` : ''}</li>`;
      }).join('')}</ol>
      <p class="hint tbx-key">Kalit: ${esc(b.key)}</p>`);
  }

  function editAgency(a) {
    dialog(`
      <h2 id="dlg-title" class="h2">Firmani tahrirlash</h2>
      <form class="tbx-form" data-form="editAgency" data-id="${a.id}">
        <label><span class="label">Firma nomi</span><input class="input" name="name" value="${esc(a.name)}" required maxlength="120"></label>
        <label><span class="label">Telefon</span><input class="input" name="phone" value="${esc(a.phone)}" maxlength="40"></label>
        <label><span class="label">Mas'ul shaxs</span><input class="input" name="contact" value="${esc(a.contact)}" maxlength="120"></label>
        <label><span class="label">Ustama, % (mijoz narxi = netto + foiz)</span><input class="input" name="markup" type="number" min="0" max="50" step="0.5" value="${esc(a.markup != null ? a.markup : 10)}"></label>
        <p class="hint">Login: <code>${esc(a.login)}</code> (o'zgarmaydi)</p>
        <div class="btn-row"><button class="btn btn-dark" type="submit">Saqlash</button><button type="button" class="btn" data-close>Bekor</button></div>
      </form>`);
  }

  function exportCsv() {
    const cell = (v) => { const s = String(v == null ? '' : v); return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const rows = [['Yaratilgan', 'Firma', 'Turi', 'Nomi', 'Operator', 'Boshlanish', 'Tugash', 'Narx (USD)', 'Holat', 'Kalit']]
      .concat(filteredBookings().map(b => [stamp(b.at), b.agency || '', PRODUCT[b.product] || b.product, b.title, b.op, b.from || '', b.to || '', b.price == null ? '' : b.price, b.status, b.key]));
    const blob = new Blob(['﻿' + rows.map(r => r.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'tezbooking-bronlar-' + state.today + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------- Hodisalar ----------
  async function onClick(e) {
    const btn = e.target.closest('[data-do]'); if (!btn || btn.disabled) return;
    const id = btn.dataset.id, what = btn.dataset.do;
    const agency = state.agencies.find(a => a.id === id);
    const booking = state.bookings.find(b => b.id === id);
    if (what === 'totpStart') {
      askConfirm({ title: '2FA ni yoqish', text: 'Davom etish uchun parolingizni yozing.',
        run: (f) => api('/admins/totp/start', f), done: (r) => { state.totpSetup = r; draw(); } });
      return;
    }
    if (what === 'totpReset' || what === 'adminDisable' || what === 'adminPassword') {
      const u = state.admins && state.admins.admins.find(x => String(x.id) === String(id));
      if (!u) return;
      if (what === 'totpReset') {
        askConfirm({ title: u.login + ': 2FA ni o\'chirish', text: 'U keyingi kirishda faqat parol bilan kiradi va 2FA ni qayta yoqishi kerak.',
          run: (f) => api('/admins/totp/reset', Object.assign({ id: u.id }, f)), done: setAdmins });
      }
      if (what === 'adminDisable') {
        const off = btn.dataset.off === '1';
        askConfirm({ title: u.login + (off ? ': akkauntni o\'chirish' : ': akkauntni yoqish'), text: off ? 'U darhol paneldan chiqariladi.' : 'U yana panelga kira oladi.',
          run: (f) => api('/admins/disable', Object.assign({ id: u.id, disabled: off }, f)), done: setAdmins });
      }
      if (what === 'adminPassword') {
        askConfirm({ title: u.login + ': parolni almashtirish', text: 'Shu akkauntning boshqa qurilmalardagi sessiyalari tugaydi.', newPassword: true,
          run: (f) => api('/admins/password', Object.assign({ id: u.id }, f)), done: (r) => { setAdmins(r); toast('Parol yangilandi.'); } });
      }
      return;
    }
    if (what === 'afilter') { state.afilter = id; return draw(); }
    if (what === 'pfilter') { state.pfilter = id; return draw(); }
    if (what === 'bstatus') { state.bstatus = id; return draw(); }
    if (what === 'csv') return exportCsv();
    if (what === 'history' && booking) return showHistory(booking);
    if (what === 'editAgency' && agency) return editAgency(agency);
    // ---- Operatorlar ----
    if (what === 'agencyOps' && agency) return showAgencyOps(agency);
    // Muammolar → firmani "Tur firmalar" ro'yxatida ochish (qidiruvda login bilan)
    if (what === 'goAgency' && agency) { state.aq = agency.login; state.afilter = 'all'; location.hash = 'agencies'; return; }
    if (what === 'linkCheck' || what === 'linkRemove') {
      const a = agency, opId = btn.dataset.op;
      if (!a) return;
      if (what === 'linkRemove' && !confirm(a.name + ': operator uzilsinmi?\nLogin va parol o\'chiriladi, qidiruvda bu operator firmaning kabineti orqali qidirilmaydi.')) return;
      btn.disabled = true;
      btn.textContent = what === 'linkCheck' ? 'Tekshirilmoqda…' : btn.textContent;
      const r = await act(() => api(what === 'linkCheck' ? '/agencies/operators/check' : '/agencies/operators/disconnect', { id: a.id, operatorId: opId }));
      if (r) { await showAgencyOps(a, what === 'linkCheck' ? checkNote(r.connection) : ''); load(); }
      else btn.disabled = false;
      return;
    }
    // Yakka test: serverda faqat shu operator (tugma darhol o'chadi — ikki marta bosish ikkinchi so'rov yubormaydi)
    if (what === 'ltOne') {
      document.querySelectorAll('[data-do="ltOne"], [data-do="covTest"]').forEach(b => { b.disabled = true; });
      if (!await ltStart([ltItem(id)])) draw();
      return;
    }
    // Matritsa katagi: shu operator, shu davlat — yakka test (bir vaqtda bitta sinov)
    if (what === 'covTest') {
      const cc = String(btn.dataset.cc || '');
      if (!/^[a-z]{2}$/.test(cc)) return;
      document.querySelectorAll('[data-do="ltOne"], [data-do="covTest"]').forEach(b => { b.disabled = true; });
      if (!await ltStart([Object.assign(ltItem(id), { country: cc })])) draw();
      return;
    }
    const op = state.ops && state.ops.find(o => o.id === id);
    if ((what === 'opToggle' || what === 'opOpen' || what === 'opDelete') && op) {
      if (what === 'opDelete' && !confirm(op.name + ' katalogdan olib tashlansinmi?\n' + (op.agencies ? op.agencies + ' ta firmaning shu operator uchun logini ham o\'chiriladi.' : ''))) return;
      if (what === 'opOpen' && op.loginOnly && !confirm(op.name + ': ochiq qidiruv yoqilsinmi?\nOperator saytida loginsiz qidiruv bo\'lsa, barcha firmalar va mehmonlar natijasida chiqadi (operator saytiga so\'rovlar ko\'payadi).')) return;
      btn.disabled = true;
      const r = await act(() => (what === 'opDelete' ? api('/operators/delete', { id })
        : api('/operators/update', what === 'opToggle' ? { id, enabled: !op.enabled } : { id, open: op.loginOnly })));
      btn.disabled = false;
      if (r) { toast(what === 'opDelete' ? op.name + ' olib tashlandi.' : 'Saqlandi.'); loadOps(); }
      return;
    }
    // Agentlar
    const agTask = state.ag.data && (state.ag.data.tasks || []).find(t => t.id === id);
    if (what === 'agOffers' && agTask) return showOffers(agTask);
    // Natijalardagi mehmonxona: xuddi shu parametrlar + mehmonxona nomi bilan yangi topshiriq — barcha agentlar shu mehmonxonani qidiradi
    if (what === 'agHotel' && agTask && agTask.parameters) {
      const hotelName = String(btn.dataset.hotel || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!hotelName) return;
      btn.disabled = true;
      const parameters = Object.assign({}, agTask.parameters, { hotelName });
      const command = hotelName + ': ' + (agTask.command || '');
      const r = await act(() => agentApi('/searches', 'POST', { parameters, command: command.slice(0, 400) }, { 'Idempotency-Key': uid() }));
      btn.disabled = false;
      if (r) { document.getElementById('dlg').close(); agentQueued(r); }
      return;
    }
    if (what === 'agCancel' && agTask) {
      if (!confirm('Vazifa to\'xtatilsinmi?\n' + (agTask.command || ''))) return;
      btn.disabled = true;
      const r = await act(() => agentApi('/searches/' + encodeURIComponent(id) + '/cancel', 'POST', {}));
      btn.disabled = false;
      if (r) { toast('Vazifa to\'xtatildi.'); loadAgents(); }
      return;
    }
    if (what === 'agResolve') {
      btn.disabled = true;
      const r = await act(() => agentApi('/alerts/' + encodeURIComponent(id) + '/resolve', 'POST', {}));
      btn.disabled = false;
      if (r) loadAgents();
      return;
    }
    if (what === 'agAddSite') {
      const name = prompt('Operator nomi'); if (!name) return;
      const url = prompt('Operator sayti (https://...)'); if (!url) return;
      const r = await act(() => agentApi('/websites', 'POST', { name, url }));
      if (r) { toast('Operator qo\'shildi (holati: ulanmagan).'); loadAgents(); }
      return;
    }

    if (what === 'unban' || what === 'banIp') {
      if (what === 'banIp' && !confirm(id + ' 1 kunga bloklansinmi?')) return;
      btn.disabled = true;
      const res = await act(() => api(what === 'unban' ? '/security/unban' : '/security/ban', what === 'unban' ? { ip: id } : { ip: id, minutes: 1440, reason: 'admin: kuzatuvdan' }));
      btn.disabled = false;
      if (res) { toast(what === 'unban' ? id + ' blokdan chiqarildi.' : id + ' bloklandi.'); loadSecurity(); }
      return;
    }

    let r = null;
    btn.disabled = true;
    if (what === 'resetPw' && agency) {
      btn.disabled = false;
      showSetPassword(agency);
      return;
    }
    if (what === 'block' && agency) {
      if (!confirm(agency.name + ' bloklansinmi?\nFirma saytga kira olmaydi va bron qila olmaydi.')) { btn.disabled = false; return; }
      r = await act(() => api('/agencies/status', { id, status: 'blocked' }));
      if (r) toast(agency.name + ' bloklandi.');
    }
    if (what === 'unblock' && agency) {
      r = await act(() => api('/agencies/status', { id, status: 'active' }));
      if (r) toast(agency.name + ' faollashtirildi.');
    }
    if (what === 'confirmPay') {
      const p = state.payments.find(x => x.id === id);
      if (!confirm('To\'lov tasdiqlansinmi?\n' + (p ? p.agency + ' · ' + tariffName(p.months) + ' · ' + payAmt(p) : '') + '\nPul hisobingizga tushganini tekshirdingizmi?')) { btn.disabled = false; return; }
      r = await act(() => api('/payments/confirm', { id }));
      if (r) toast('To\'lov tasdiqlandi. Tarif ' + dateOf(r.to) + ' gacha faol.');
    }
    if (what === 'showReceipt') {
      btn.disabled = false;
      const p = state.payments.find(x => x.id === id);
      dialog(`
        <div class="row-between"><h2 id="dlg-title" class="h2">To'lov cheki</h2><button type="button" class="btn btn-sm" data-close>Yopish</button></div>
        <p class="muted">${p ? esc(p.agency + ' · ' + tariffName(p.months) + ' · ' + payAmt(p)) : ''}</p>
        <img src="/api/admin/payments/receipt?id=${encodeURIComponent(id)}&t=${p ? p.receiptAt : ''}" alt="To'lov cheki" style="max-width:100%;max-height:70vh;display:block;margin:0 auto;border-radius:12px">`, true);
      return;
    }
    if (what === 'cancelPay') {
      btn.disabled = false;
      const p = state.payments.find(x => x.id === id);
      dialog(`
        <h2 id="dlg-title" class="h2">To'lovni rad etish</h2>
        <p class="muted">${p ? esc(p.agency + ' · ' + payAmt(p)) : ''}. Sababi firmaga ko'rinadi.</p>
        <form id="reject-form" class="tbx-form">
          <label><span class="label">Sabab</span><select class="input" name="reason"><option value="not_received">Pul tushmagan</option><option value="wrong_amount">Summa to'g'ri kelmadi</option><option value="bad_receipt">Chek o'qilmadi</option></select></label>
          <div class="btn-row"><button type="submit" class="btn btn-dark">Rad etish</button><button type="button" class="btn" data-close>Orqaga</button></div>
        </form>`);
      document.getElementById('reject-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const x = await act(() => api('/payments/cancel', { id, reason: ev.target.reason.value }));
        if (x) { document.getElementById('dlg').close(); toast('To\'lov rad etildi.'); load(); }
      });
      return;
    }
    if (what === 'payTg') {
      btn.disabled = false;
      const x = await act(() => api('/payments/telegram-code', { id: '' }));
      if (x) dialog(`
        <h2 id="dlg-title" class="h2">Telegramni ulash</h2>
        <p>${x.bot ? '<b>@' + esc(x.bot) + '</b> botiga' : 'Botga'} shu matnni yuboring (10 daqiqa, bir marta ishlaydi):</p>
        <p><code>/owner ${esc(x.code)}</code></p>
        <div class="btn-row"><button type="button" class="btn btn-dark" data-close>Yopish</button></div>`);
      return;
    }
    if (what === 'payTgOff') {
      if (!confirm('Bu Telegram uzilsinmi?\nUnga cheklar kelmaydi va u to\'lovni tasdiqlay olmaydi.')) { btn.disabled = false; return; }
      r = await act(() => api('/payments/telegram-unlink', { id }));
      if (r) toast('Telegram uzildi.');
    }
    if (what === 'cancelBooking' && booking) {
      if (!confirm('"' + booking.title + '" bronini bekor qilasizmi?' + (booking.agency ? '\nFirma: ' + booking.agency : ''))) { btn.disabled = false; return; }
      r = await act(() => api('/cancel', { id }));
    }
    if (what === 'restore' && booking) r = await act(() => api('/restore', { id }));
    if (what === 'confirmBooking' && booking) {
      if (!confirm('"' + booking.title + '" — operator bronni tasdiqladimi?')) { btn.disabled = false; return; }
      r = await act(() => api('/confirm', { id }));
    }
    btn.disabled = false;
    if (r) load();
  }

  function onInput(e) {
    const el = e.target;
    if (el.id === 'aq') { state.aq = el.value; draw(); }
    if (el.id === 'bq') { state.bq = el.value; draw(); }
    if (el.id === 'bproduct' && e.type === 'change') { state.bproduct = el.value; draw(); }
    if (el.id === 'ag-oq' && e.type === 'input') { state.ag.oq = el.value; draw(); }
    if (el.id === 'ag-cmd') state.ag.draft = el.value;
    // Operatorlarni sinash: mezonlar, har operator yo'nalishi va navbatga belgisi (qayta chizishda saqlanadi)
    if (el.dataset && el.dataset.ltF) ltForm()[el.dataset.ltF] = el.value;
    if (el.dataset && el.dataset.ltRoute) state.lt.routes[el.dataset.ltRoute] = el.value;
    if (el.dataset && el.dataset.ltSel) state.lt.sel[el.dataset.ltSel] = el.checked;
    // Operatorni yoqish / o'chirish
    if (el.matches('input[data-site]') && e.type === 'change') {
      const on = el.checked;
      el.disabled = true;
      act(() => agentApi('/websites/' + encodeURIComponent(el.dataset.site), 'PATCH', { enabled: on })).then(r => {
        if (r) { toast((r.website ? r.website.name : 'Operator') + (on ? ' yoqildi.' : ' o\'chirildi.')); loadAgents(); }
        else { el.checked = !on; el.disabled = false; }
      });
    }
  }

  async function onSubmit(e) {
    const form = e.target;
    const kind = form.id === 'f-agency' ? 'agency' : form.dataset.form;
    if (!kind) return;
    e.preventDefault();
    if (!form.reportValidity()) return;
    const data = Object.fromEntries(new FormData(form));
    const submit = form.querySelector('[type=submit]');
    if (submit) submit.disabled = true;
    let r = null;
    if (kind === 'agency') {
      r = await act(() => api('/agencies', data));
      if (r) { form.reset(); showCredentials('Tur firma qo\'shildi', r.agency, r.password); }
    }
    if (kind === 'extend') {
      const a = state.agencies.find(x => x.id === form.dataset.id);
      const t = state.tariffs.find(x => x.id === data.tariff);
      if (a && t && confirm(a.name + ' uchun ' + tariffName(t.months) + ' tarif berilsinmi?\nTo\'lov "qo\'lda" (naqd / bank) deb yoziladi: ' + usd(t.price) + '.')) {
        r = await act(() => api('/agencies/extend', { id: a.id, tariff: t.id }));
        if (r) toast(a.name + ': tarif ' + dateOf(r.to) + ' gacha faol.');
      }
    }
    if (kind === 'adminCreate') {
      askConfirm({ title: 'Yangi admin: ' + data.login, text: 'Bu akkaunt panelning hamma bo\'limlariga kira oladi.',
        run: (f) => api('/admins/create', Object.assign({}, data, f)),
        done: (x) => { form.reset(); setAdmins(x); toast('Admin qo\'shildi: ' + data.login + '. U o\'z akkaunti bilan kirib, 2FA ni yoqsin.'); } });
    }
    if (kind === 'totpConfirm') {
      r = await act(() => api('/admins/totp/confirm', { code: data.code }));
      if (r) { state.totpSetup = null; state.admins = Object.assign({}, state.admins, { admins: r.admins }); toast('2FA yoqildi. Endi kirishda ilovadagi kod ham so\'raladi.'); draw(); }
    }
    if (kind === 'editAgency') {
      r = await act(() => api('/agencies/update', Object.assign({ id: form.dataset.id }, data)));
      if (r) { document.getElementById('dlg').close(); toast('Saqlandi.'); }
    }
    if (kind === 'payDetails') {
      r = await act(() => api('/payments/details', { id: '', card: data.card, holder: data.holder, note: data.note }));
      if (r) toast('Rekvizitlar saqlandi.');
    }
    if (kind === 'tariff') {
      r = await act(() => api('/tariffs', { id: form.dataset.id, price: Number(data.price), active: !!data.active }));
      if (r) toast(tariffName(r.months) + ' tarif saqlandi.');
    }
    // Navbat bilan sinash: belgilangan operatorlar birin-ketin (serverda bitta ish; biri tugagach keyingisi)
    if (kind === 'ltRun') {
      const items = ltOps(state.ops).filter(o => state.lt.sel[o.id] !== false).map(o => ltItem(o.id));
      if (!items.length) { toast('Kamida bitta operatorni belgilang.'); if (submit) submit.disabled = false; return; }
      if (document.activeElement) document.activeElement.blur();
      if (!await ltStart(items) && submit) submit.disabled = false;
      return;
    }
    if (kind === 'opLimit') {
      const res = await act(() => api('/live-budget', { id: form.dataset.id, limit: Number(data.limit) }));
      if (submit) submit.disabled = false;
      if (res) { if (document.activeElement) document.activeElement.blur(); toast('Limit saqlandi: soatiga ' + res.limit + ' ta so\'rov.'); loadOps(); }
      return;
    }
    if (kind === 'addOperator') {
      const res = await act(() => api('/operators', { name: data.name, url: data.url, platform: data.platform, open: !!data.open }));
      if (submit) submit.disabled = false;
      if (res) {
        form.reset();
        // Fokus formada qolsa, avtomatik qayta chizish (editing) ro'yxatni yangilamaydi
        if (document.activeElement) document.activeElement.blur();
        toast(res.operator.name + ' qo\'shildi. Endi firmalarga login/parolini ulang (Tur firmalar → Operatorlar).');
        loadOps();
      }
      return;
    }
    if (kind === 'linkOp') {
      const a = state.agencies.find(x => x.id === form.dataset.id);
      const saved = a && await act(() => api('/agencies/operators/connect', { id: a.id, operatorId: data.operatorId, login: data.login, password: data.password || '' }));
      let note = '';
      if (saved) {
        if (submit) submit.textContent = 'Tekshirilmoqda…';
        const checked = saved.connection.searchable
          ? await act(() => api('/agencies/operators/check', { id: a.id, operatorId: data.operatorId }))
          : null;
        note = checked ? checkNote(checked.connection)
          : 'Saqlandi. Bu operatorda avtomatik qidiruv yo\'q — firma agenti operator saytiga shu login bilan o\'zi kiradi.';
        await showAgencyOps(a, note);
        load();
      } else if (submit) submit.disabled = false;
      return;
    }
    if (kind === 'ban') {
      const res = await act(() => api('/security/ban', { ip: data.ip.trim(), minutes: Number(data.minutes), reason: data.reason || 'qo\'lda' }));
      if (submit) submit.disabled = false;
      if (res) { form.reset(); toast(res.ip + ' bloklandi.'); loadSecurity(); }
      return;
    }
    // ---- Agentlar ----
    if (kind === 'agcmd' || kind === 'agsearch' || kind === 'agsettings') {
      let a = null;
      if (kind === 'agcmd') {
        a = await act(() => agentApi('/agent/searches', 'POST', { command: data.command }, { 'Idempotency-Key': uid() }));
        if (a && a.status === 'needs_clarification') { state.ag.clarify = a; a = null; draw(); }
        else if (a) { state.ag.clarify = null; state.ag.draft = ''; agentQueued(a); }
      }
      if (kind === 'agsearch') {
        const ages = String(data.childrenAges || '').trim();
        const parameters = {
          destination: data.destination, country: data.country, date: data.date,
          nights: Number(data.nights), adults: Number(data.adults),
          childrenAges: ages ? ages.split(',').map(x => Number(x.trim())) : [],
          budget: data.budget ? Number(data.budget) : null, currency: data.currency, departureAirport: data.departureAirport || null,
          mealPlan: data.mealPlan || null, hotelStars: data.hotelStars ? Number(data.hotelStars) : null,
          hotelName: String(data.hotelName || '').trim() || null
        };
        a = await act(() => agentApi('/searches', 'POST', { parameters }, { 'Idempotency-Key': uid() }));
        if (a) { form.reset(); agentQueued(a); }
      }
      if (kind === 'agsettings') {
        const body = {};
        Object.keys(data).forEach(k => { body[k] = Number(data[k]); });
        a = await act(() => agentApi('/settings', 'POST', body));
        if (a) toast('Sozlamalar saqlandi.');
      }
      if (submit) submit.disabled = false;
      if (a) { if (document.activeElement) document.activeElement.blur(); loadAgents(); }
      return;
    }
    if (submit) submit.disabled = false;
    if (r) load();
  }
  function agentQueued(a) {
    const t = a.task || {};
    toast(a.duplicate ? 'Bu topshiriq avval yuborilgan.'
      : t.status === 'blocked' ? 'Topshiriq saqlandi, lekin mos (ulangan) operator yo\'q.'
        : 'Topshiriq navbatga qo\'yildi: ' + (a.selectedWorkers || t.totalWorkers || 0) + ' ta ishchi.', t.status === 'blocked');
  }

  // ---------- Ma'lumotlarni yuklash ----------
  async function load() {
    try {
      const [stats, list, ag, pay, tar, prob] = await Promise.all([api('/stats'), api('/bookings'), api('/agencies'), api('/payments'), api('/tariffs'),
        api('/problems').catch(() => ({ problems: [] }))]);
      state.problems = prob.problems || [];
      state.stats = stats; state.bookings = list.bookings; state.today = list.today;
      state.agencies = ag.agencies; state.payments = pay.payments; state.payDetails = pay.details || {}; state.ownerChats = pay.ownerChats || []; state.tariffs = tar.tariffs;
      if (state.tab === 'agents') return loadAgents();
      if (state.tab === 'security') return loadSecurity();
      if (state.tab === 'operators') return loadOps();
      if (!editing()) draw();
    } catch (err) {
      if (err.status === 401) showLogin('Sessiya tugadi, qayta kiring.');
    }
  }
  // Agentlar bo'limi ma'lumotlari (faqat shu bo'lim ochilganda yuklanadi)
  let agLoading = null;
  function loadAgents() {
    if (agLoading) return agLoading;
    agLoading = (async () => {
      try {
        const [overview, main, websites, searches, alerts, logs, settings] = await Promise.all([
          agentApi('/overview'), agentApi('/main-agent'), agentApi('/websites'), agentApi('/searches?limit=50'),
          agentApi('/alerts?limit=50'), agentApi('/logs?limit=50'), agentApi('/settings')]);
        state.ag.data = { overview, main, websites: websites.websites, tasks: searches.tasks, alerts: alerts.alerts, logs: logs.logs, settings: settings.settings };
        state.ag.error = '';
        startAgentEvents();
      } catch (err) {
        if (err.status === 401) { showLogin('Sessiya tugadi, qayta kiring.'); return; }
        state.ag.error = err.status === 404 || !err.status
          ? 'Agentlar faqat server bilan ishlaydi: terminalda npm start (yoki npm run demo) ni ishga tushiring.'
          : 'Agentlar ma\'lumotini yuklab bo\'lmadi: ' + (err.code || err.message);
      } finally { agLoading = null; }
      if (state.tab === 'agents' && document.getElementById('view') && !editing()) draw();
    })();
    return agLoading;
  }
  // Vazifa holati o'zgarganda (navbat, ishchi, natija) — darhol yangilanadi (SSE)
  function startAgentEvents() {
    if (agEs || typeof EventSource !== 'function') return;
    let timer = 0;
    agEs = new EventSource('/api/admin/agents/events');
    agEs.addEventListener('update', () => {
      if (state.tab !== 'agents') return;
      clearTimeout(timer); timer = setTimeout(loadAgents, 300);
    });
    agEs.addEventListener('error', () => { if (agEs && agEs.readyState === 2) agEs = null; });
  }
  function setLive(on) {
    const el = document.getElementById('live'); if (!el) return;
    el.classList.toggle('on', on);
    el.lastElementChild.textContent = on ? 'Jonli' : 'Ulanmoqda…';
  }
  function route() {
    const h = location.hash.slice(1);
    state.tab = TABS.some(t => t[0] === h) ? h : 'overview';
    if (document.getElementById('view')) { draw(); if (state.tab === 'agents') loadAgents(); if (state.tab === 'security') loadSecurity(); if (state.tab === 'operators') loadOps(); }
  }
  // Operatorlar katalogi (Operatorlar bo'limi va firma oynasidagi ro'yxat uchun)
  async function loadOps() {
    try {
      const [r, bud, log, lt, cov] = await Promise.all([api('/operators'), api('/live-budget').catch(() => null), api('/live-searches').catch(() => null),
        api('/live-test').catch(() => null), api('/live-coverage').catch(() => null)]);
      state.ops = r.operators; state.opsError = ''; state.budget = bud; state.searches = log && log.searches; state.coverage = cov;
      if (lt) { state.lt.data = lt; if (ltRunning() && !state.lt.timer) ltPoll(); }
    } catch (err) {
      if (err.status === 401) { showLogin('Sessiya tugadi, qayta kiring.'); return; }
      state.opsError = ERR[err.code] || (err.status === 404 || !err.status
        ? 'Operatorlar bo\'limi faqat server bilan ishlaydi (onlayn demo versiyada yo\'q).'
        : 'Operatorlarni yuklab bo\'lmadi: ' + (err.code || err.message));
    }
    if (state.tab === 'operators' && document.getElementById('view') && !editing()) draw();
  }
  window.addEventListener('hashchange', route);

  async function start() {
    route();
    shell();
    draw();
    // Kurs (login'dan keyin ham): /me faqat kirgan owner'ga fx beradi
    if (!state.fx) api('/me').then(m => { if (m && m.fx) { state.fx = m.fx; if (!editing()) draw(); } }).catch(() => {});
    await load();
    if (es) es.close();
    let timer = 0;
    es = new EventSource('/api/events');
    es.addEventListener('hello', () => { setLive(true); load(); });
    es.addEventListener('bookings', () => { clearTimeout(timer); timer = setTimeout(load, 150); });
    es.addEventListener('error', () => setLive(false));
  }

  // ---------- Boshlash ----------
  (async function init() {
    if (!/^https?:$/.test(location.protocol)) {
      screen('Server kerak', 'Admin panel faqat server orqali ishlaydi. Terminalda <code>npm start</code> ni ishga tushiring va <b>http://localhost:3001</b> ni oching.');
      return;
    }
    // Javob kelmasa — oq sahifa o'rniga tushuntirish (masalan, brauzerda ko'p TezBooking oynasi ochiq va ulanishlar band)
    const slow = setTimeout(() => {
      screen('Server javob bermayapti', 'Sahifani yangilang (F5). Takrorlansa — boshqa TezBooking oynalarini yopib, qayta oching.');
    }, 15000);
    try {
      const me = await api('/me');
      clearTimeout(slow);
      loginInfo = { accounts: !!me.accounts, legacy: me.legacy !== false };
      if (me.siteUrl) siteUrl = me.siteUrl;
      if (me.fx) state.fx = me.fx;
      if (me.authed) start(); else showLogin();
    } catch (err) {
      clearTimeout(slow);
      if (err.status === 503) screen('Admin panel o\'chiq', '<code>.env</code> fayliga <code>ADMIN_PASSWORD=...</code> qatorini yozing va serverni qayta ishga tushiring.');
      else screen('Server bilan aloqa yo\'q', 'Server ishlayotganini tekshiring (<code>npm start</code>) va sahifani yangilang.');
    }
  })();
})();
