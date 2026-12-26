/*
 * TezBooking — tur firma admin paneli (kabinet.html, manzil: /admin).
 *
 * Firma o'z login/paroli bilan kiradi (server/accounts.js → /api/agency/login, cookie tb_agency).
 * Bo'limlar:  Umumiy | Arizalar | Operatorlar | Telegram bot | Sozlamalar
 *  - Umumiy:      tarif, keyingi to'lovgacha necha kun qoldi, tarif sotib olish/uzaytirish, to'lovlar tarixi
 *  - Arizalar:    Telegram'dan kelgan va qo'lda qo'shilgan so'rovlar, AI qo'ng'iroq va uning natijasi (server/voice/index.js)
 *  - Operatorlar: firmaning o'z operator kabinetlari (login + parol) — qidiruv shular orqali (server/agency-panel.js)
 *  - Telegram:    botni ulash kodi (/link KOD) va post qo'yish tartibi
 *  - Sozlamalar:  ustama foizi, parolni almashtirish
 * Parol (firmaniki ham, operator kabinetiniki ham) hech qachon sahifaga qaytmaydi.
 */
(function () {
  'use strict';

  const root = document.getElementById('kabinet');
  const DAY = 86400000;
  const TABS = [['home', 'Umumiy'], ['leads', 'Arizalar'], ['operators', 'Operatorlar'], ['telegram', 'Telegram bot'], ['settings', 'Sozlamalar']];
  const LINK_ST = { pending: ['wait', 'Tekshirilmagan'], ok: ['ok', 'Kirildi ✓'], failed: ['off', 'Kirib bo\'lmadi'], manual: ['past', 'Faqat havola'] };
  const LINK_ERR = {
    auth_failed: 'Login yoki parol noto\'g\'ri. Qidiruvda ishlatilmaydi (operator hisobni bloklamasin) — to\'g\'risini kiriting.',
    no_form: 'Operator saytida kirish formasi topilmadi.',
    verification_required: 'Operator sayti «robot emasman» tekshiruvini so\'radi — keyinroq qayta tekshiring.',
    unreachable: 'Operator sayti javob bermadi. Keyinroq qayta tekshiring.',
    key_lost: 'Saqlangan parolni ochib bo\'lmadi — parolni qayta kiriting.'
  };
  const ERR = {
    no_pending: 'Ulanish so\'rovi muddati o\'tgan — yangi kod olib, botga qayta yuboring.', bot_off: 'Telegram bot hozir o\'chiq.',
    bot_error: 'Botga xabar yuborib bo\'lmadi — birozdan keyin qayta urinib ko\'ring.',
    bad_login: 'Login yoki parol noto\'g\'ri.', blocked: 'Firma bloklangan. TezBooking bilan bog\'laning.',
    rate_limited: 'Juda ko\'p urinish. Birozdan keyin qayta urinib ko\'ring.', bad_operator: 'Operatorni tanlang.',
    bad_password: 'Parolni kiriting.', too_many_checks: 'Tekshirishlar soni ko\'p bo\'ldi — 10 daqiqadan keyin qayta tekshiring.',
    bad_tariff: 'Tarif topilmadi.', pending_review: 'Oldingi to\'lovingiz hali tekshirilmoqda.', bad_image: 'Rasm mos kelmadi. JPG yoki PNG rasm tanlang.', no_change: 'Bu to\'lov allaqachon ko\'rib chiqilgan.', bad_markup: 'Ustama 0 dan 50 gacha bo\'lsin.', bad_old: 'Joriy parol noto\'g\'ri.',
    bad_phone: 'Telefon raqami noto\'g\'ri. Masalan: +998 90 123 45 67', phone_off: 'AI telefon serverda hali yoqilmagan.', line_busy: 'Liniya band: AI hozir boshqa mijoz bilan gaplashyapti.',
    closed_hours: 'Mijozlarga faqat 10:00 dan 18:00 gacha qo\'ng\'iroq qilinadi.', do_not_call: 'Bu mijoz qo\'ng\'iroq qilmaslikni so\'ragan.', phone_error: 'Telefon stansiyasi javob bermadi (Asterisk).',
    ig_token: 'Instagram bu kalitni qabul qilmadi. Uni to\'liq nusxalab, qayta qo\'ying.', ig_permission: 'Kalitda xabarlarni o\'qish ruxsati yo\'q (instagram_business_manage_messages).', ig_network: 'Instagram javob bermadi. Birozdan keyin urinib ko\'ring.',
    no_key: 'Gemini kaliti serverda yo\'q.', bad_key: 'Gemini kaliti ishlamadi.', gemini_quota: 'AI limiti tugadi. Birozdan keyin urinib ko\'ring.', daily_limit: 'Bugungi AI qo\'ng\'iroqlar limiti tugadi.',
    weak: 'Yangi parol kamida 8 belgi, harf va raqamdan iborat bo\'lsin.', operators_disabled: 'Operator ulash hozircha o\'chiq.'
  };
  const PAY_ST = { pending: ['wait', 'Kutilmoqda'], paid: ['ok', 'To\'langan'], cancelled: ['off', 'Bekor qilingan'] };
  const LEAD_ST = { new: ['wait', 'Yangi'], manager_call: ['ok', 'Menejer bog\'lansin'], send_offer: ['ok', 'Taklif yuborilsin'], call_later: ['wait', 'Keyinroq qo\'ng\'iroq'],
    not_interested: ['past', 'Qiziqmadi'], do_not_call: ['off', 'Qo\'ng\'iroq qilinmasin'] };
  const LEAD_SRC = { telegram: 'Telegram', instagram: 'Instagram', site: 'Sayt', phone: 'Telefon' };
  const CALL_ST = { ringing: 'Jiringlayapti…', talking: 'AI gaplashyapti…', no_answer: 'Javob bermadi', failed: 'Qo\'ng\'iroq uzilib qoldi', done: 'AI gaplashdi' };
  const REASON = { not_received: 'Pul hisobga tushmagan', wrong_amount: 'Summa to\'g\'ri kelmadi', bad_receipt: 'Chek o\'qilmadi' };

  const state = { tab: 'home', me: null, tariffs: [], mode: 'manual', panel: { bot: '' }, ops: null, tgCode: null, note: '', agent: null, agentCode: null, leads: null };

  // ---------- Yordamchilar ----------
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const p2 = (n) => (n < 10 ? '0' : '') + n;
  const dateOf = (ms) => { if (!ms) return '—'; const d = new Date(ms); return p2(d.getDate()) + '.' + p2(d.getMonth() + 1) + '.' + d.getFullYear(); };
  const stamp = (ms) => { if (!ms) return '—'; const d = new Date(ms); return dateOf(ms) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()); };
  const grp = (v) => Math.round(v || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  // Tarif narxlari dollarda (yonida taxminiy so'm, Markaziy bank kursi); 2026-12-02 gacha bo'lgan to'lovlar so'mda (cur 'UZS')
  const som = (v, cur) => (cur === 'UZS' ? grp(v) + ' so\'m'
    : '$' + grp(v) + (state.rate ? ' (≈ ' + grp(Math.round(v * state.rate / 1000) * 1000) + ' so\'m)' : ''));
  const tariffName = (m) => (m === 12 ? '1 yillik' : m + ' oylik');

  async function api(path, body) {
    const opts = { cache: 'no-store', credentials: 'same-origin' };
    if (body !== undefined) Object.assign(opts, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const resp = await fetch(path, opts);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) { const err = new Error(data.error || 'http_' + resp.status); err.status = resp.status; err.code = data.error; throw err; }
    return data;
  }
  async function act(fn) {
    try { return await fn(); }
    catch (err) {
      if (err.status === 401) { showLogin('Sessiya tugadi, qayta kiring.'); return null; }
      toast(ERR[err.code] || 'Bajarib bo\'lmadi: ' + (err.code || err.message), true);
      return null;
    }
  }
  let toastTimer = 0;
  function toast(text, bad) {
    const el = document.getElementById('toast'); if (!el) return;
    el.textContent = text;
    el.className = 'tbx-toast show' + (bad ? ' bad' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'tbx-toast'; }, 4500);
  }

  const logo = '<img class="logo-brand" src="images/logo-horizontal.png?v=20261120a" width="136" height="34" alt="TezBooking">';
  const brand = `<div class="tbx-brand">${logo}<em>tur firma</em></div>`;

  // ---------- Kirish ----------
  function showLogin(error) {
    root.innerHTML = `
<main class="tbx-center">
  <div class="card tbx-login">
    ${brand}
    <h1 class="h2">Tur firma paneliga kirish</h1>
    <p class="muted">TezBooking bergan firma logini va paroli bilan kiring. Akkaunt yo'qmi? Saytda TezBooking bilan bog'laning.</p>
    <form class="tbx-form" id="login" novalidate>
      <label class="label" for="lg">Login</label>
      <input id="lg" class="input" autocomplete="username" required>
      <label class="label" for="pw">Parol</label>
      <input id="pw" class="input" type="password" autocomplete="current-password" required>
      <p class="tbx-error" role="alert">${esc(error || '')}</p>
      <button class="btn btn-dark" type="submit">Kirish</button>
    </form>
  </div>
</main>`;
    const form = document.getElementById('login');
    document.getElementById('lg').focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const login = document.getElementById('lg').value.trim(), password = document.getElementById('pw').value;
      if (!login || !password) { showLogin('Login va parolni kiriting.'); return; }
      form.querySelector('button').disabled = true;
      try { state.me = await api('/api/agency/login', { login, password }); start(); }
      catch (err) { showLogin(ERR[err.code] || (err.status === 401 ? ERR.bad_login : 'Server bilan aloqa yo\'q.')); }
    });
  }

  // ---------- Panel ----------
  function shell() {
    const a = state.me.agency;
    root.innerHTML = `
<header class="topbar">
  <div class="container tbx-top">
    ${brand}
    <span class="tbx-live on"><i></i><span>${esc(a.name)}</span></span>
    <div class="tbx-top-right">
      <a class="btn btn-ghost btn-sm" href="/">Saytga o'tish</a>
      <button type="button" class="btn btn-ghost btn-sm" id="logout">Chiqish</button>
    </div>
  </div>
  <nav class="container tbx-tabs" aria-label="Bo'limlar" id="tabs"></nav>
</header>
<main class="container tbx-main" id="view"></main>
<div class="tbx-toast" id="toast" role="status" aria-live="polite"></div>`;
    document.getElementById('logout').addEventListener('click', async () => {
      try { await api('/api/agency/logout', {}); } catch (e) { /* baribir chiqamiz */ }
      state.me = null; state.leads = null; showLogin();
    });
  }
  function draw() {
    document.getElementById('tabs').innerHTML = TABS.map(([id, label]) =>
      `<a href="#${id}" ${state.tab === id ? 'aria-current="page"' : ''}>${esc(label)}</a>`).join('');
    document.getElementById('view').innerHTML = { home: viewHome, leads: viewLeads, operators: viewOperators, telegram: viewTelegram, settings: viewSettings }[state.tab]();
  }

  // ---- Umumiy: tarif va to'lov ----
  function planBox(a, pending) {
    if (a.active) {
      const left = Math.max(0, Math.ceil((a.paidUntil - Date.now()) / DAY));
      const warn = left <= 7;
      return `<div class="card tbx-tile"><span class="label">Keyingi to'lovgacha</span>
        <strong class="${warn ? 'tbx-s-wait' : ''}">${left} kun</strong>
        <span class="hint">Tarif ${esc(dateOf(a.paidUntil))} gacha faol${warn ? ' — tez orada uzaytiring' : ''}</span></div>`;
    }
    const text = pending ? 'To\'lov tasdiqlanishini kutyapti' : a.paidUntil ? 'Tarif muddati tugagan (' + dateOf(a.paidUntil) + ')' : 'Tarif olinmagan';
    return `<div class="card tbx-tile"><span class="label">Tarif</span><strong class="tbx-s-off">Faol emas</strong><span class="hint">${esc(text)}. Narxlar, bron va Telegram postlar faqat faol tarif bilan ochiladi.</span></div>`;
  }
  // Ochiq to'lov so'rovi: rekvizitlar va chek yuborish
  function payBox(p) {
    if (!p) return '';
    const d = state.me.payDetails || {};
    return `
<section class="card tbx-table-card" aria-labelledby="h-open">
  <h2 id="h-open" class="h2">To'lov: ${esc(tariffName(p.months))} — ${esc(som(p.amount, p.currency))}</h2>
  ${d.card ? `<p>O'tkazish uchun: <b>${esc(d.card)}</b>${d.holder ? ' · ' + esc(d.holder) : ''}</p>${d.note ? `<p class="hint">${esc(d.note)}</p>` : ''}` : '<p>To\'lov rekvizitlarini TezBooking\'dan so\'rang.</p>'}
  <p class="hint">To'lov raqami: <b>${esc(p.id.slice(0, 8).toUpperCase())}</b></p>
  ${p.receipt ? '<p class="card tbx-notice">Chek yuborildi. Pul tushgani tekshirilmoqda, tasdiqlangach tarif ochiladi.</p>' : ''}
  <form class="tbx-grid-form" data-form="receipt" data-id="${esc(p.id)}">
    <label><span class="label">Chek rasmi</span><input class="input input-sm" name="file" type="file" accept="image/*" required></label>
    <button class="btn ${p.receipt ? '' : 'btn-dark'}" type="submit">${p.receipt ? 'Boshqa rasm yuborish' : 'Chekni yuborish'}</button>
  </form>
</section>`;
  }
  function viewHome() {
    const me = state.me, a = me.agency;
    const ops = state.ops ? state.ops.connections : [];
    const okOps = ops.filter(c => c.status === 'ok').length;
    const tariffs = state.tariffs.map(t => `
      <div class="card tbx-tile"><span class="label">${esc(tariffName(t.months))}</span><strong>${esc(som(t.price))}</strong>
        <button type="button" class="btn btn-dark btn-sm" data-do="pay" data-id="${esc(t.id)}">${a.active ? 'Uzaytirish' : 'Sotib olish'}</button></div>`).join('');
    const pays = (me.payments || []).map(p => {
      const st = PAY_ST[p.status] || ['past', p.status];
      return `<tr><td data-th="Sana">${esc(stamp(p.at))}</td><td data-th="Tarif">${esc(tariffName(p.months))}</td><td data-th="Summa" class="num">${esc(som(p.amount, p.currency))}</td>
        <td data-th="Holat"><span class="tbx-status tbx-s-${st[0]}">${esc(p.status === 'pending' ? (p.receipt ? 'Tekshirilmoqda' : 'Chek kutilmoqda') : st[1])}</span>${REASON[p.reason] ? `<span class="hint tbx-sub">${esc(REASON[p.reason])}</span>` : ''}</td><td data-th="Davr">${p.from ? esc(dateOf(p.from) + ' – ' + dateOf(p.to)) : '—'}</td></tr>`;
    }).join('');
    return `
${tgPendingBox()}
<section aria-labelledby="h-home">
  <h1 id="h-home" class="h2">${esc(a.name)}</h1>
  <div class="tbx-stats">
    ${planBox(a, (me.pending || []).length)}
    <a class="card tbx-tile tbx-tile-link" href="#operators"><span class="label">Operatorlar</span><strong>${ops.length}</strong><span class="hint">${okOps} tasi kabinetga kirdi</span></a>
    <a class="card tbx-tile tbx-tile-link" href="#telegram"><span class="label">Telegram bot</span><strong>Post</strong><span class="hint">kanalga tur postlari</span></a>
    <a class="card tbx-tile tbx-tile-link" href="#settings"><span class="label">Ustama</span><strong>${esc(a.markup)}%</strong><span class="hint">mijoz narxi = netto + foiz</span></a>
  </div>
</section>
${payBox((me.pending || [])[0])}
<section class="card tbx-table-card" aria-labelledby="h-pay">
  <h2 id="h-pay" class="h2">${a.active ? 'Tarifni uzaytirish' : 'Tarif sotib olish'}</h2>
  <p class="hint">${state.mode === 'demo' ? 'Demo rejim: to\'lov pulsiz darhol tasdiqlanadi.'
    : 'Tarifni tanlang, pulni o\'tkazing va chek rasmini yuboring. TezBooking pul tushganini tasdiqlagach tarif darhol ochiladi. Yangi muddat joriy muddat oxiridan qo\'shiladi.'}</p>
  <div class="tbx-stats">${tariffs || '<p class="muted">Tariflar hozircha yo\'q.</p>'}</div>
</section>
<section class="card tbx-table-card" aria-labelledby="h-hist">
  <h2 id="h-hist" class="h2">To'lovlar</h2>
  ${pays ? `<div class="tbx-scroll"><table class="tbx-table"><thead><tr><th>Sana</th><th>Tarif</th><th class="num">Summa</th><th>Holat</th><th>Davr</th></tr></thead><tbody>${pays}</tbody></table></div>`
    : '<p class="tbx-empty muted">Hali to\'lov yo\'q.</p>'}
</section>`;
  }

  // ---- Arizalar ----
  const phoneText = (p) => p.replace(/^(\+998)(\d{2})(\d{3})(\d{2})(\d{2})$/, '$1 $2 $3 $4 $5');
  function leadRow(l) {
    const st = LEAD_ST[l.status] || ['past', l.status], busy = l.callState === 'ringing' || l.callState === 'talking';
    const offers = l.offers.map(o => `<li><b>${esc(o.hotel)}${o.stars ? ' ' + esc(o.stars) + '★' : ''}</b>, ${esc(o.date)}, ${esc(o.nights)} kecha: mijozga $${grp(o.client)}${o.liked ? ' <span class="tbx-status tbx-s-ok">Tanladi</span>' : ''}</li>`).join('');
    return `<tr>
      <td data-th="Mijoz"><b>${esc(l.name || 'Ismsiz')}</b><span class="hint tbx-sub">${esc([LEAD_SRC[l.source] || l.source, l.contact].filter(Boolean).join(' '))}</span><span class="hint tbx-sub">${esc(stamp(l.createdAt))}</span></td>
      <td data-th="So'rov" class="tbx-lead-text">${esc(l.text || '—')}</td>
      <td data-th="Telefon"><form class="tbx-lead-phone" data-form="leadPhone" data-id="${esc(l.id)}">
        <input class="input input-sm" name="phone" type="tel" value="${esc(phoneText(l.phone))}" placeholder="+998 90 123 45 67" aria-label="Telefon raqami" maxlength="20">
        <button class="btn btn-sm" type="submit">Saqlash</button></form></td>
      <td data-th="Natija"><span class="tbx-status tbx-s-${st[0]}">${esc(st[1])}</span>${l.callState ? `<span class="hint tbx-sub">${esc(CALL_ST[l.callState] || '')}${busy || !l.calledAt ? '' : ', ' + esc(stamp(l.calledAt))}</span>` : ''}
        ${l.summary ? `<p class="tbx-lead-text">${esc(l.summary)}</p>` : ''}${l.callback ? `<p class="hint">Qachon: ${esc(l.callback)}</p>` : ''}${offers ? `<ul class="tbx-list">${offers}</ul>` : ''}</td>
      <td class="tbx-actions"><button type="button" class="btn btn-dark btn-sm" data-do="dial" data-id="${esc(l.id)}"${busy || !l.phone || l.status === 'do_not_call' || !state.leads.phone.ready ? ' disabled' : ''}>AI qo'ng'iroq qilsin</button></td></tr>`;
  }
  const IG_ERR = { token: 'Kalit eskirgan yoki bekor qilingan. Yangi kalit qo\'ying.', permission: 'Kalitda xabarlarni o\'qish ruxsati yo\'q. Yangi kalit qo\'ying.', network: 'Instagram vaqtincha javob bermayapti, o\'zi qayta urinadi.' };
  function viewInstagram(ig) {
    const broken = ig && (ig.error === 'token' || ig.error === 'permission');
    return `
<section class="card tbx-table-card" aria-labelledby="h-ig">
  <h2 id="h-ig" class="h2">Instagram</h2>
  ${ig ? `<p><span class="tbx-status tbx-s-${ig.error ? 'wait' : 'ok'}">${ig.error ? 'Muammo bor' : 'Ulangan'}</span> <b>@${esc(ig.username)}</b></p>
  <p class="hint">${ig.error ? esc(IG_ERR[ig.error] || ig.error) : `Yangi xabarlar yarim daqiqa ichida arizaga tushadi. Raqam yozmagan mijozdan ${ig.reply ? 'raqami bir marta so\'raladi' : 'raqam so\'ralmaydi'}.`}</p>` : ''}
  ${!ig || broken ? `<ol class="tbx-list">
    <li>Instagram akkaunt <b>professional</b> (Business yoki Creator) bo'lsin.</li>
    <li><a href="https://developers.facebook.com/apps" target="_blank" rel="noopener noreferrer">Meta ilovasida</a>: <b>Instagram → API setup with Instagram business login → Generate token</b>, shu akkaunt bilan kiring va kalitni nusxalang.</li>
    <li>Kalitni shu yerga qo'ying. U shifrlanib saqlanadi, Instagram paroli kerak emas.</li>
  </ol>
  <form class="tbx-grid-form" data-form="instagram" autocomplete="off">
    <label><span class="label">Instagram kaliti</span><input class="input input-sm" name="token" type="password" required maxlength="1000" autocomplete="off"></label>
    <label class="tbx-check"><input type="checkbox" name="reply" value="1" checked> <span>Raqam yozmagan mijozdan bir marta raqam so'ralsin</span></label>
    <button class="btn btn-dark" type="submit">Instagram'ni ulash</button>
  </form>` : ''}
  ${ig ? '<div class="btn-row"><button type="button" class="btn btn-sm" data-do="igOff">Uzish</button></div>' : ''}
</section>`;
  }
  function viewLeads() {
    if (!state.leads) return '<section class="card tbx-table-card"><p class="muted">Yuklanmoqda…</p></section>';
    if (state.leads.error) return `<section class="card tbx-table-card"><p>${state.leads.error === 'subscription_required' ? 'Arizalar faol tarif bilan ochiladi.' : 'Arizalarni yuklab bo\'lmadi.'}</p></section>`;
    const { leads, phone } = state.leads;
    return `
<section class="card tbx-table-card" aria-labelledby="h-leads">
  <h1 id="h-leads" class="h2">Arizalar</h1>
  <p class="hint">Telegram (<a href="#telegram">ulash</a>) va Instagram akkauntingizga yozilgan tur so'rovlari shu yerga o'zi tushadi. AI mijozga qo'ng'iroq qilib, mos paketlarni taklif qiladi va natijani yozib qo'yadi.</p>
  ${!phone.ready ? '<div class="card tbx-notice">AI telefon serverda hali yoqilmagan, qo\'ng\'iroq tugmasi ishlamaydi.</div>'
    : phone.live ? '' : '<div class="card tbx-notice"><b>Sinov rejimi:</b> qo\'ng\'iroq mijozga ketmaydi, faqat sinov telefoni (MicroSIP) jiringlaydi.</div>'}
  ${leads.length ? `<div class="tbx-scroll"><table class="tbx-table tbx-leads"><thead><tr><th>Mijoz</th><th>So'rov</th><th>Telefon</th><th>Natija</th><th><span class="sr-only">Amallar</span></th></tr></thead><tbody>${leads.map(leadRow).join('')}</tbody></table></div>`
    : '<p class="tbx-empty muted">Hali ariza yo\'q.</p>'}
</section>
<section class="card tbx-table-card" aria-labelledby="h-lead-add">
  <h2 id="h-lead-add" class="h2">Ariza qo'shish</h2>
  <p class="hint">Boshqa joydan kelgan so'rovni shu yerga yozing.</p>
  <form class="tbx-grid-form" data-form="lead" autocomplete="off">
    <label><span class="label">Qayerdan</span><select class="input input-sm" name="source"><option value="instagram">Instagram</option><option value="telegram">Telegram</option><option value="phone">Telefon</option><option value="site">Boshqa</option></select></label>
    <label><span class="label">Mijoz ismi</span><input class="input input-sm" name="name" maxlength="80"></label>
    <label><span class="label">Telefon</span><input class="input input-sm" name="phone" type="tel" maxlength="20" placeholder="+998 90 123 45 67"></label>
    <label><span class="label">Mijozning xabari</span><input class="input input-sm" name="text" maxlength="1000" required placeholder="17-yanvarga Turkiya, 2 kishi, 7 kecha"></label>
    <button class="btn btn-dark" type="submit">Qo'shish</button>
  </form>
</section>${viewInstagram(state.leads.instagram)}`;
  }

  // ---- Operatorlar ----
  function viewOperators() {
    if (!state.ops) return '<section class="card tbx-table-card"><p class="muted">Yuklanmoqda…</p></section>';
    const { connections, catalog, active } = state.ops;
    const linked = new Set(connections.map(c => c.operatorId));
    const options = catalog.map(op => `<option value="${esc(op.id)}">${esc(op.name)}${op.searchable ? '' : ' — faqat havola'}${linked.has(op.id) ? ' (ulangan — yangilash)' : ''}</option>`).join('');
    const rows = connections.map(c => {
      const st = LINK_ST[c.status] || ['past', c.status];
      return `<tr>
        <td data-th="Operator"><b>${esc(c.name)}</b>${c.site ? `<a class="hint tbx-sub" href="${esc(c.site)}" target="_blank" rel="noopener noreferrer">Operator saytini ochish</a>` : ''}</td>
        <td data-th="Login"><code>${esc(c.login)}</code></td>
        <td data-th="Holat"><span class="tbx-status tbx-s-${st[0]}">${esc(st[1])}</span>${c.error ? `<span class="hint tbx-sub">${esc(LINK_ERR[c.error] || c.error)}</span>` : ''}${c.checkedAt ? `<span class="hint tbx-sub">tekshirildi: ${esc(stamp(c.checkedAt))}</span>` : ''}</td>
        <td class="tbx-actions">
          ${c.searchable ? `<button type="button" class="btn btn-sm" data-do="check" data-id="${esc(c.operatorId)}">Tekshirish</button>` : ''}
          <button type="button" class="btn btn-sm tbx-danger" data-do="disconnect" data-id="${esc(c.operatorId)}">Uzish</button>
        </td></tr>`;
    }).join('');
    return `
<section class="card tbx-table-card" aria-labelledby="h-ops">
  <h1 id="h-ops" class="h2">Operator kabinetlaringiz</h1>
  <p class="hint">Operatorlar bilan shartnomangizdagi <b>o'z</b> kabinet login va parolingizni ulang. Saytda qidirganingizda shu operator
    sizning kabinetingiz orqali qidiriladi (shartnoma narxlaringiz), natija faqat sizga ko'rinadi. Parol shifrlangan holda saqlanadi.</p>
  ${active ? '' : '<div class="card tbx-notice">Tarifingiz faol emas: o\'z kabinetlaringiz bilan qidiruv tarif faollashgach ishlaydi (hozir umumiy natijalar ko\'rsatiladi).</div>'}
  ${rows ? `<div class="tbx-scroll"><table class="tbx-table"><thead><tr><th>Operator</th><th>Login</th><th>Holat</th><th><span class="sr-only">Amallar</span></th></tr></thead><tbody>${rows}</tbody></table></div>`
    : '<p class="tbx-empty muted">Hali operator ulanmagan.</p>'}
</section>
<section class="card tbx-table-card" aria-labelledby="h-link">
  <h2 id="h-link" class="h2">Operator ulash yoki loginni yangilash</h2>
  <form class="tbx-grid-form" data-form="link" autocomplete="off">
    <label><span class="label">Operator</span><select class="input input-sm" name="operatorId" required>${options}</select></label>
    <label><span class="label">Kabinet logini</span><input class="input input-sm" name="login" required maxlength="200" autocomplete="off"></label>
    <label><span class="label">Kabinet paroli</span><input class="input input-sm" name="password" type="password" maxlength="200" autocomplete="new-password" placeholder="ulangan operatorda bo'sh — eski parol qoladi"></label>
    <button class="btn btn-dark" type="submit">Saqlash va tekshirish</button>
  </form>
  <p class="hint">Saqlangach login operator saytida bir marta tekshiriladi. Ro'yxatda yo'q operator kerak bo'lsa — TezBooking'ga yozing, qo'shib beramiz.</p>
</section>
${viewAgent()}`;
  }

  // ---- Bu kompyuterni ulash (brauzer kengaytmasi: qidiruv firmaning o'z brauzeridan ketadi) ----
  function viewAgent() {
    const a = state.agent;
    const connected = a && a.connected;
    const dot = connected ? 'tbx-ok' : 'tbx-muted';
    const statusText = connected
      ? ('Ulangan — qidiruvlarni kutmoqda' + (a.lastSeen ? ' (oxirgi: ' + stamp(a.lastSeen) + ')' : ''))
      : 'Ulanmagan';
    const relogin = (a && a.relogin) || [];
    const reloginBox = relogin.length ? `
    <div class="card tbx-notice" role="alert" style="margin-top:12px">
      <b>Quyidagi operatorlarga brauzeringizda qayta kiring:</b>
      <ul class="tbx-list">${relogin.map(r => `<li>${esc(r.host)} — login yoki CAPTCHA kerak. Operatorni oching va o'zingiz kiring.</li>`).join('')}</ul>
      <p class="hint">TezBooking CAPTCHA'ni o'zi yechmaydi — buni faqat siz o'z brauzeringizda qilasiz.</p>
    </div>` : '';
    const codeBox = state.agentCode ? `
    <div class="tbx-code" style="margin-top:10px">
      <span class="label">Ulash kodi (kengaytmaga kiriting):</span>
      <strong class="tbx-bigcode">${esc(state.agentCode.code)}</strong>
      <span class="hint">10 daqiqa amal qiladi</span>
    </div>` : '';
    return `
<section class="card tbx-table-card" aria-labelledby="h-agent">
  <h2 id="h-agent" class="h2">Bu kompyuterni ulash (kengaytma)</h2>
  <p class="hint">Qidiruv so'rovlari firmaning <b>o'z brauzeridan</b>, o'z login qilingan operator oynalaridan ketadi.
  Operatorlarga odatdagidek o'zingiz kirib turasiz; CAPTCHA chiqsa — o'zingiz yechasiz. Dastur buni hech qachon o'zi qilmaydi.</p>
  <p><span class="tbx-dot ${dot}"></span> ${esc(statusText)}${a && a.queued ? ' · navbatda: ' + a.queued : ''}</p>
  ${codeBox}
  <div style="margin-top:10px"><button type="button" class="btn btn-dark btn-sm" data-do="agentCode">${connected ? 'Boshqa kompyuterni ulash' : 'Bu kompyuterni ulash'}</button></div>
  ${reloginBox}
  <p class="hint" style="margin-top:10px">Kengaytmani o'rnatish: Chrome → chrome://extensions → Developer mode → «Load unpacked» → <code>extension</code> papkasi. Keyin kodni kengaytmaga kiriting.</p>
</section>`;
  }

  // Botga to'g'ri kod yuborildi — ulanish faqat firma shu yerda tasdiqlasa (begona odam kodni taxmin qilsa ham ulanmaydi)
  function tgPendingBox() {
    const p = state.me && state.me.tgPending;
    if (!p) return '';
    return `
<div class="card tbx-notice" role="alert">
  Telegram'da <b>${esc(p.name || 'nomaʼlum')}</b> botni firmangizga ulamoqchi. Bu siz yoki xodimingiz bo'lsa — tasdiqlang; tanimasangiz — rad eting.
  <div class="btn-row">
    <button type="button" class="btn btn-dark btn-sm" data-do="tgConfirm" data-id="1">Tasdiqlash</button>
    <button type="button" class="btn btn-ghost btn-sm" data-do="tgConfirm" data-id="0">Rad etish</button>
  </div>
</div>`;
  }

  // ---- Telegram bot ----
  function viewTelegram() {
    const bot = state.panel.bot;
    const code = state.tgCode && state.tgCode.exp > Date.now() ? state.tgCode.code : '';
    return `
<section class="card tbx-table-card" aria-labelledby="h-tg">
  <h1 id="h-tg" class="h2">Telegram bot — kanalingizga tur postlari</h1>
  ${bot ? '' : '<div class="card tbx-notice">Telegram bot hozir serverda o\'chiq. TezBooking bilan bog\'laning.</div>'}
  ${tgPendingBox()}
  <ol class="tbx-list">
    <li>Telegram'da ${bot ? `<a href="https://t.me/${esc(bot)}" target="_blank" rel="noopener noreferrer"><b>@${esc(bot)}</b></a>` : 'TezBooking botini'} oching va <b>Start</b> bosing.</li>
    <li>Pastdagi tugma bilan <b>ulash kodini</b> oling va botga <code>/link KOD</code> deb yuboring (kod 10 daqiqa, bir marta ishlaydi),
      so'ng shu sahifada <b>«Tasdiqlash»</b>ni bosing.</li>
    <li>Kanalingizda botni <b>admin</b> qiling («Post yozish» huquqi) va botga <code>@kanal</code> nomini yuboring (⚙️ Sozlamalar).</li>
    <li>Botda <b>📝 Post yaratish</b> → davlat → tunlar → qachon → bot operatorlarning haqiqiy narxlaridan eng arzon turlarni ko'rsatadi →
      birini yoki «Top-5»ni tanlang → <b>📤 Kanalga joylash</b>. Narxga ustamangiz (${esc(state.me.agency.markup)}%) qo'shiladi.</li>
  </ol>
  <div class="btn-row">
    <button type="button" class="btn btn-dark" data-do="tgCode"${bot ? '' : ' disabled'}>Ulash kodini olish</button>
    ${code ? `<span class="tbx-cred"><b>/link ${esc(code)}</b> <span class="hint">— shu matnni botga yuboring (10 daqiqa ichida)</span></span>` : ''}
  </div>
</section>
<section class="card tbx-table-card" aria-labelledby="h-tg-leads">
  <h2 id="h-tg-leads" class="h2">Mijozlar yozgan so'rovlar — «Arizalar»ga</h2>
  <ol class="tbx-list">
    <li>Avval botni yuqoridagi kod bilan firmangizga ulang.</li>
    <li>Mijozlar yozadigan Telegram akkauntda: <b>Sozlamalar → Chat Automation</b> (ba'zi ilovalarda <b>Telegram Business → Chatbots</b>) → ${bot ? `<code>@${esc(bot)}</code>` : 'TezBooking boti'}ni qo'shing.</li>
    <li>Qaysi suhbatlar: yangi suhbatlarni qo'shib, <b>kontaktlaringizni chiqarib tashlang</b>. Bot raqam yozmagan mijozdan uni so'rashi uchun «xabarga javob berish» ruxsatini yoqing.</li>
  </ol>
  <p class="hint">Faqat tur so'rovlari saqlanadi, boshqa yozishmalar saqlanmaydi.</p>
</section>`;
  }

  // ---- Sozlamalar ----
  function viewSettings() {
    const a = state.me.agency;
    return `
<section class="card tbx-table-card" aria-labelledby="h-mk">
  <h1 id="h-mk" class="h2">Ustama foizi</h1>
  <p class="hint">Mijoz narxi = operator netto narxi + shu foiz. Saytdagi «Mijoz narxi» va Telegram postlari shundan hisoblanadi.</p>
  <form class="tbx-grid-form" data-form="markup">
    <label><span class="label">Ustama, %</span><input class="input input-sm" name="markup" type="number" min="0" max="50" step="0.5" value="${esc(a.markup)}" required></label>
    <button class="btn btn-dark" type="submit">Saqlash</button>
  </form>
</section>
<section class="card tbx-table-card" aria-labelledby="h-pw">
  <h2 id="h-pw" class="h2">Parolni almashtirish</h2>
  <p class="hint">Login: <code>${esc(a.login)}</code>. Parol almashgach boshqa qurilmalardagi sessiyalar yopiladi.</p>
  <form class="tbx-grid-form" data-form="password" autocomplete="off">
    <label><span class="label">Joriy parol</span><input class="input input-sm" name="old" type="password" autocomplete="current-password" required></label>
    <label><span class="label">Yangi parol</span><input class="input input-sm" name="password" type="password" minlength="8" autocomplete="new-password" required></label>
    <button class="btn btn-dark" type="submit">Almashtirish</button>
  </form>
</section>`;
  }

  // ---------- Hodisalar ----------
  root.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-do]'); if (!btn || btn.disabled) return;
    const id = btn.dataset.id, what = btn.dataset.do;
    if (what === 'pay') {
      const t = state.tariffs.find(x => x.id === id);
      if (!t || !confirm(tariffName(t.months) + ' tarif — ' + som(t.price) + '.\nTo\'lov so\'rovi yaratilsinmi?')) return;
      btn.disabled = true;
      const r = await act(() => api('/api/agency/pay', { tariff: id }));
      btn.disabled = false;
      if (r) {
        state.me = r;
        toast(r.payment && r.payment.status === 'paid' ? 'Tarif ' + dateOf(r.agency.paidUntil) + ' gacha faol.' : 'So\'rov yaratildi. Pulni o\'tkazing va chek rasmini yuboring.');
        draw();
      }
    }
    if (what === 'check' || what === 'disconnect') {
      const c = state.ops && state.ops.connections.find(x => x.operatorId === id);
      if (what === 'disconnect' && !confirm((c ? c.name : 'Operator') + ' uzilsinmi?\nLogin va parol o\'chiriladi.')) return;
      btn.disabled = true;
      if (what === 'check') btn.textContent = 'Tekshirilmoqda…';
      const r = await act(() => api('/api/agency/operators/' + what, { operatorId: id }));
      if (r) { if (what === 'check') toast(checkText(r.connection)); await loadOps(); draw(); }
      else { btn.disabled = false; if (what === 'check') btn.textContent = 'Tekshirish'; }
    }
    if (what === 'igOff') {
      if (!confirm('Instagram uzilsinmi? Yangi xabarlar arizaga tushmaydi, eski arizalar qoladi.')) return;
      await act(() => api('/api/agency/voice/instagram', { disconnect: true }));
      await loadLeads(); draw();
    }
    if (what === 'dial') {
      const l = state.leads.leads.find(x => x.id === id);
      if (!l || !confirm((l.name || 'Mijoz') + ', ' + phoneText(l.phone) + '\nMijoz unga qo\'ng\'iroq qilinishiga rozimi?\n\nOK bossangiz, AI hozir qo\'ng\'iroq qiladi.')) return;
      btn.disabled = true;
      await act(() => api('/api/agency/voice/dial', { id, consent: true }));
      await loadLeads(); draw();
    }
    if (what === 'tgCode') {
      btn.disabled = true;
      const r = await act(() => api('/api/agency/telegram-code', {}));
      btn.disabled = false;
      if (r) { state.tgCode = { code: r.code, exp: Date.now() + (r.ttl || 600) * 1000 }; draw(); watchTg(); }
    }
    if (what === 'agentCode') {
      btn.disabled = true;
      const r = await act(() => api('/api/agency/agent/code', {}));
      btn.disabled = false;
      if (r) { state.agentCode = { code: r.code, exp: Date.now() + (r.ttl || 600) * 1000 }; draw(); watchAgent(); }
    }
    if (what === 'tgConfirm') {
      const accept = id === '1';
      btn.disabled = true;
      const r = await act(() => api('/api/agency/telegram-confirm', { accept }));
      if (r) { state.me = r; state.tgCode = null; toast(accept ? 'Telegram bot firmangizga ulandi ✓' : 'Ulanish rad etildi.'); }
      else { try { state.me = await api('/api/agency/me'); } catch (err) { /* keyin */ } }
      draw();
    }
  });
  function checkText(c) {
    if (!c) return 'Saqlandi.';
    if (c.status === 'ok') return c.name + ': kirildi ✓ — qidiruv endi sizning kabinetingiz orqali.';
    if (c.status === 'failed') return c.name + ': kirib bo\'lmadi. ' + (LINK_ERR[c.error] || c.error);
    return c.name + ': saqlandi.';
  }

  root.addEventListener('submit', async (e) => {
    const form = e.target, kind = form.dataset.form;
    if (!kind) return;
    e.preventDefault();
    if (!form.reportValidity()) return;
    const data = Object.fromEntries(new FormData(form));
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    if (kind === 'link') {
      submit.textContent = 'Tekshirilmoqda…';
      const r = await act(() => api('/api/agency/operators/connect', { operatorId: data.operatorId, login: data.login, password: data.password || '' }));
      if (r) {
        toast(r.error ? ERR[r.error] : r.checked ? checkText(r.connection)
          : 'Saqlandi. Bu operatorda avtomatik qidiruv yo\'q — saytiga shu login bilan o\'zingiz kirasiz.', r.connection && r.connection.status === 'failed');
        if (document.activeElement) document.activeElement.blur();
        await loadOps(); draw(); return;
      }
      submit.textContent = 'Saqlash va tekshirish';
    }
    if (kind === 'instagram') {
      const r = await act(() => api('/api/agency/voice/instagram', { token: data.token, reply: !!data.reply }));
      if (r) { toast('Instagram ulandi.'); if (document.activeElement) document.activeElement.blur(); await loadLeads(); draw(); return; }
    }
    if (kind === 'lead' || kind === 'leadPhone') {
      const r = await act(() => api('/api/agency/voice/lead', kind === 'lead' ? data : { id: form.dataset.id, phone: data.phone }));
      if (r) { toast(kind === 'lead' ? 'Ariza qo\'shildi.' : 'Raqam saqlandi.'); if (document.activeElement) document.activeElement.blur(); await loadLeads(); draw(); return; }
    }
    if (kind === 'receipt') {
      const label = submit.textContent;
      submit.textContent = 'Yuborilmoqda…';
      let image = null;
      try { image = await window.TezReceipt.toJpeg(form.file.files[0]); } catch (err) { toast(ERR.bad_image, true); }
      const r = image && await act(() => api('/api/agency/receipt', { id: form.dataset.id, image }));
      if (r) { state.me = r; toast('Chek yuborildi. Tasdiqlangach tarif ochiladi.'); draw(); return; }
      submit.textContent = label;
    }
    if (kind === 'markup') {
      const r = await act(() => api('/api/agency/markup', { markup: Number(data.markup) }));
      if (r) { state.me = r; toast('Ustama saqlandi: ' + r.agency.markup + '%.'); draw(); return; }
    }
    if (kind === 'password') {
      const r = await act(() => api('/api/agency/password', { old: data.old, password: data.password }));
      if (r) { form.reset(); toast('Parol almashtirildi.'); }
    }
    submit.disabled = false;
  });

  // ---------- Yuklash ----------
  async function loadOps() {
    try { state.ops = await api('/api/agency/operators'); } catch (e) { if (e.status === 401) showLogin('Sessiya tugadi, qayta kiring.'); }
  }
  async function loadAgent() {
    try { state.agent = await api('/api/agency/agent/status'); } catch (e) { /* holatni keyingi safar olamiz */ }
  }
  async function loadLeads() {
    try { state.leads = await api('/api/agency/voice/leads'); }
    catch (e) { if (e.status === 401) showLogin('Sessiya tugadi, qayta kiring.'); else if (!state.leads || e.status === 402) state.leads = { error: e.code || 'server' }; }
  }
  // Arizalar bo'limi ochiq turganda yangilanib turadi; yozilayotgan matn yo'qolmasin
  setInterval(async () => {
    if (document.hidden || !state.me || state.tab !== 'leads') return;
    const before = JSON.stringify(state.leads);
    await loadLeads();
    const typing = document.activeElement && document.activeElement.closest('form') || [...document.querySelectorAll('#view form input')].some(i => i.value !== i.defaultValue || i.checked !== i.defaultChecked);
    if (state.tab === 'leads' && JSON.stringify(state.leads) !== before && !typing && document.getElementById('view')) draw();
  }, 3000);
  // Ulash kodi chiqarilgach / Operatorlar bo'limida — kengaytma holatini (ulanish, qayta-kirish) yangilab turamiz
  let agentWatch = 0;
  function watchAgent() {
    clearInterval(agentWatch);
    agentWatch = setInterval(async () => {
      if (document.hidden || !state.me || state.tab !== 'operators') return;
      const before = JSON.stringify(state.agent);
      await loadAgent();
      // kod muddati tugagan bo'lsa ko'rsatmaymiz
      if (state.agentCode && state.agentCode.exp < Date.now()) state.agentCode = null;
      if (JSON.stringify(state.agent) !== before && (!document.activeElement || !document.activeElement.closest('form'))) draw();
    }, 6000);
  }
  function route() {
    const h = location.hash.slice(1);
    state.tab = TABS.some(t => t[0] === h) ? h : 'home';
    if (document.getElementById('view')) draw();
    if (state.tab === 'leads') loadLeads().then(() => { if (state.tab === 'leads' && document.getElementById('view')) draw(); });
  }
  window.addEventListener('hashchange', route);

  // Kod olingach botga yuboriladi: 10 daqiqa davomida har 5 soniyada so'rov keldimi — tekshiramiz
  let tgWatch = 0;
  function watchTg() {
    clearInterval(tgWatch);
    tgWatch = setInterval(async () => {
      if (!state.tgCode || state.tgCode.exp < Date.now() || !state.me) { clearInterval(tgWatch); return; }
      if (document.hidden) return;
      try {
        const me = await api('/api/agency/me');
        const had = !!(state.me && state.me.tgPending);
        state.me = me;
        if (!!me.tgPending !== had && (!document.activeElement || !document.activeElement.closest('form'))) draw();
      } catch (e) { /* keyingi safar */ }
    }, 5000);
  }

  async function start() {
    const [tar, panel] = await Promise.all([api('/api/tariffs').catch(() => ({ tariffs: [] })), api('/api/agency/panel').catch(() => ({}))]);
    state.tariffs = tar.tariffs || []; state.mode = tar.mode || 'manual'; state.rate = tar.rate || 0; state.panel = panel || {};
    await loadOps();
    if (!state.me) return;
    loadAgent().then(() => { if (state.tab === 'operators') draw(); });
    watchAgent();
    shell(); route();
    // Tarif holati (owner to'lovni tasdiqlasa) — har daqiqada yangilanadi
    setInterval(async () => {
      if (document.hidden || !state.me) return;
      try { state.me = await api('/api/agency/me'); if (!document.activeElement || !document.activeElement.closest('form')) draw(); } catch (e) { /* keyingi safar */ }
    }, 60000);
  }

  (async function init() {
    try { state.me = await api('/api/agency/me'); start(); }
    catch (err) { showLogin(err.status && err.status !== 401 ? 'Server bilan aloqa yo\'q.' : ''); }
  })();
})();
