/*
 * TezBooking — admin panel API'si.  Sahifa: /admin  (admin.html)
 *
 * Kirish: .env faylidagi ADMIN_PASSWORD. Parol yozilmagan bo'lsa, admin panel o'chiq.
 * Sessiya: HttpOnly cookie (12 soat), server xotirasida saqlanadi — server qayta ishga tushsa, qayta kirish kerak.
 *
 *   POST /api/admin/login      { password }  -> cookie
 *   POST /api/admin/logout
 *   GET  /api/admin/me         kirganmi
 *   GET  /api/admin/stats      ko'rsatkichlar
 *   GET  /api/admin/bookings   barcha bronlar (bekor qilinganlari ham)
 *   GET  /api/admin/history?key=...
 *   POST /api/admin/cancel     { key }
 *   POST /api/admin/restore    { key }
 *
 *   Tur firmalar:
 *   GET  /api/admin/agencies
 *   POST /api/admin/agencies            { name, login, phone?, contact?, password? }  -> parol bir marta qaytariladi
 *   POST /api/admin/agencies/update     { id, name, phone, contact }
 *   POST /api/admin/agencies/reset      { id }            -> yangi parol
 *   POST /api/admin/agencies/status     { id, status }    active | blocked
 *   POST /api/admin/agencies/extend     { id, tariff }    naqd / bank o'tkazmasi: tarifni qo'lda berish
 *   To'lovlar va tariflar:
 *   GET  /api/admin/payments
 *   POST /api/admin/payments/confirm    { id }
 *   POST /api/admin/payments/cancel     { id }
 *   GET  /api/admin/tariffs
 *   POST /api/admin/tariffs             { id, price, active }
 *
 *   Operatorlar va tur firmalarning operator kabinetlari (server/operators.js):
 *   GET  /api/admin/operators                       katalog (kodga kiritilgan + admin qo'shgan)
 *   POST /api/admin/operators                       { name, platform: samo|other, url, open? }  yangi operator
 *   POST /api/admin/operators/update                { id, name?, enabled?, open? }   (faqat admin qo'shgan)
 *   POST /api/admin/operators/delete                { id }
 *   GET  /api/admin/agencies/operators?id=<firma>   firmaning ulangan operatorlari (parolsiz)
 *   POST /api/admin/agencies/operators/connect      { id, operatorId, login, password }  (parol bo'sh — eski parol qoladi)
 *   POST /api/admin/agencies/operators/check        { id, operatorId }   operator saytida login/parolni tekshirish
 *   POST /api/admin/agencies/operators/disconnect   { id, operatorId }
 *
 *   Operatorlarni sinash (server/live/tester.js):
 *   GET  /api/admin/live-coverage                   operator × yo'nalish matritsasi (haqiqiy qidiruvlardan)
 *   GET  /api/admin/live-test                       joriy ish va oxirgi natijalar
 *   POST /api/admin/live-test                       { items: [{ op, country, date, nights, adults, ... }] }  1 ta — yakka, ko'p — navbat bilan
 *
 *   Xavfsizlik (server/security.js):
 *   GET  /api/admin/security            bloklangan IP'lar, kuzatuvdagilar, oxirgi hodisalar
 *   POST /api/admin/security/ban        { ip, minutes?, reason? }
 *   POST /api/admin/security/unban      { ip }
 *
 *   Agentlar (Main Agent, navbat, ishchilar) — Owner API'sining o'zi, admin sessiyasi bilan:
 *   /api/admin/agents/overview, /main-agent, /websites, /searches, /agent/searches, /settings, /alerts, /logs, /events ...
 *   (server/owner/index.js, server.js da ulanadi)
 */
'use strict';

const crypto = require('crypto');
const authUsers = require('./admin-auth');
const { clientIp, secureAttr } = require('./net');

const COOKIE = 'tb_admin';
const SESSION_MS = 12 * 3600 * 1000;
const LOGIN_TRIES_PER_MIN = 5;

const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:.]{2,45}$/i;
const DAY = 86400000;

// Owner panel → "Muammolar": har bir firma bo'yicha e'tibor talab qiladigan holatlar (eng muhimlari birinchi).
// agencies — accounts.listAgencies() + operators: { n, failed } (server/operators.js → countsByAgency)
function agencyProblems(agencies, now = Date.now()) {
  const out = [];
  const add = (a, kind, severity, text) => out.push({ agencyId: a.id, name: a.name, login: a.login, kind, severity, text });
  (agencies || []).forEach(a => {
    if (a.status === 'blocked') { add(a, 'blocked', 'info', 'Bloklangan'); return; }
    const ops = a.operators || { n: 0, failed: 0 };
    if (a.pending) add(a, 'pending_payment', 'high', a.pending + " ta to'lov tasdiqlanishini kutyapti");
    if (ops.failed) add(a, 'operator_login_failed', 'high', ops.failed + ' ta operator logini ishlamayapti');
    if (a.active) {
      const d = Math.ceil((a.paidUntil - now) / DAY);
      if (d <= 7) add(a, 'expiring', 'warn', 'Tarif ' + d + ' kunda tugaydi');
      if (!ops.n) add(a, 'no_operators', 'info', 'Operator ulanmagan (umumiy natijalar bilan ishlaydi)');
      if (!a.lastLogin || now - a.lastLogin > 14 * DAY) add(a, 'inactive', 'info', "14 kundan beri saytga kirmagan");
    } else if (a.paidUntil) add(a, 'expired', 'high', 'Tarif muddati tugagan');
    else if (!a.pending) add(a, 'no_tariff', 'info', 'Tarif olinmagan');
  });
  const rank = { high: 0, warn: 1, info: 2 };
  return out.sort((x, y) => rank[x.severity] - rank[y.severity]);
}

function createAdminApi({ db, sendJson, readBody, notify, password, accounts, shield, operators, live, fx, botStatus, liveTester, env = process.env }) {
  const sessions = new Map();           // token -> { exp, login, userId } (userId null — umumiy parol bilan kirgan)
  const tries = new Map();              // ip -> [vaqtlar]
  const pendingTotp = new Map();        // userId -> 2FA yoqilayotgan yangi sir (tasdiq kodi kelguncha)

  // Admin akkauntlari (2026-12-11 audit): har adminning o'z logini, paroli va 2FA si. Birinchi faol akkaunt yaratilgach
  // umumiy ADMIN_PASSWORD bilan kirish yopiladi. Akkauntga kira olmay qolinsa — serverda ADMIN_LEGACY_LOGIN=1 (vaqtincha).
  const users = db && db.adminUsers ? db.adminUsers : null;
  const enabled = !!password || !!(users && users.count() > 0);
  const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();
  const passHash = password ? hash(password) : null;
  const legacyOpen = () => !!passHash && (!users || users.count() === 0 || env.ADMIN_LEGACY_LOGIN === '1');
  const today = () => { const n = new Date(); return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())).toISOString().slice(0, 10); };

  function tokenOf(req) {
    const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([a-f0-9]{64})'));
    return m ? m[1] : null;
  }
  function sessionOf(req) {
    const tok = tokenOf(req);
    const s = tok && sessions.get(tok);
    if (!s) return null;
    if (s.exp < Date.now()) { sessions.delete(tok); return null; }
    // Akkaunt o'chirilgan bo'lsa — sessiya ham tugaydi
    if (s.userId && users) { const u = users.byId(s.userId); if (!u || u.disabled) { sessions.delete(tok); return null; } }
    return s;
  }
  const authed = (req) => !!sessionOf(req);
  const dropSessions = (userId, keep) => sessions.forEach((s, tok) => { if (s.userId === userId && tok !== keep) sessions.delete(tok); });

  // Admin akkauntiga tegadigan amallar (yaratish, parol, o'chirish, 2FA): ochiq qolgan yoki o'g'irlangan sessiyaning
  // o'zi yetmaydi — amalni bajarayotgan admin O'Z parolini (2FA yoqilgan bo'lsa kodini ham) qayta kiritadi.
  // Umumiy parol bilan kirgan sessiya — ADMIN_PASSWORD ni. Javob: null (tasdiqlandi) yoki xato kodi.
  function confirmSelf(req, body) {
    const me = sessionOf(req);
    const pw = typeof body.confirmPassword === 'string' && body.confirmPassword.length <= 256 ? body.confirmPassword : '';
    if (!me || !pw) return 'confirm_required';
    let error = null;
    if (me.userId) {
      const u = users.byId(me.userId);
      if (!authUsers.verifyPassword(pw, u.pass_hash)) error = 'bad_confirm';
      else if (u.totp_on) {
        if (!body.confirmCode) return 'confirm_required';
        const k = authUsers.verifyCode(u.totp_secret, body.confirmCode, { lastCounter: u.totp_last });
        if (k == null || !users.useCounter(u.id, k)) error = 'bad_confirm_code';
      }
    } else if (!passHash || !crypto.timingSafeEqual(hash(pw), passHash)) error = 'bad_confirm';
    if (!error) { me.badConfirm = 0; return null; }
    if (shield) shield.report(clientIp(req), 'auth_fail', 'admin_confirm');
    me.badConfirm = (me.badConfirm || 0) + 1;
    if (me.badConfirm >= LOGIN_TRIES_PER_MIN) sessions.delete(tokenOf(req));        // parol topishga urinish — sessiya yopiladi
    return error;
  }
  function tooMany(ip) {
    const now = Date.now();
    const list = (tries.get(ip) || []).filter(ts => now - ts < 60000);
    tries.set(ip, list);
    return list.length >= LOGIN_TRIES_PER_MIN;
  }
  const cookie = (tok, maxAge) => `${COOKIE}=${tok}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secureAttr()}`;

  async function jsonBody(req) {
    // CSRF'dan himoya: faqat JSON so'rovlar (oddiy forma bilan yuborib bo'lmaydi)
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) return null;
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) { return null; }
    // Jurnal uchun: amal qaysi yozuvga (faqat identifikatorlar — parol, karta va boshqa qiymatlar yozilmaydi)
    if (body && typeof body === 'object') {
      req.auditTarget = ['id', 'agencyId', 'operatorId', 'login', 'ip', 'tariff', 'key']
        .filter(k => typeof body[k] === 'string' || typeof body[k] === 'number')
        .map(k => k + '=' + String(body[k]).slice(0, 60)).join(' ');
    }
    return body;
  }
  // Owner panel jurnali (server/db.js → admin_log): kirish, chiqish, noto'g'ri parol va har bir o'zgartiruvchi amal
  function audit(req, action, ok, target, who) {
    if (!db || typeof db.adminLog !== 'function') return;
    const s = who === undefined ? sessionOf(req) : null;
    const by = who !== undefined ? who : s ? s.login : '';
    const t = target != null ? target : (req.auditTarget || '');
    try { db.adminLog({ ip: clientIp(req), action, target: (by ? 'by=' + by + (t ? ' ' : '') : '') + t, ok }); }
    catch (e) { console.error('[admin] jurnalga yozilmadi:', e.message); }
  }
  const keyOf = (body) => (body && typeof body.key === 'string' && body.key.length <= 300 ? body.key : '');

  async function handle(req, res, pathname, url, opts) {
    const siteUrl = (opts && opts.siteUrl) || '/';
    if (!enabled) return sendJson(res, 503, { error: 'admin_disabled' });
    const route = pathname.slice('/api/admin'.length);

    if (route === '/login') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method' });
      const ip = clientIp(req);
      if (tooMany(ip)) { if (shield) shield.report(ip, 'rate_limited', 'admin_login'); return sendJson(res, 429, { error: 'rate_limited' }); }
      const body = await jsonBody(req);
      const pw = body && typeof body.password === 'string' && body.password.length <= 256 ? body.password : null;
      const login = body && typeof body.login === 'string' ? body.login.trim().slice(0, 64) : '';
      const fail = (error, who) => {
        tries.get(ip).push(Date.now());
        if (shield) shield.report(ip, 'auth_fail', 'admin');
        audit(req, error === 'bad_code' ? 'login_2fa' : 'login', false, '', who || '');
        return sendJson(res, 401, { error });
      };
      let session = null;
      if (login && users) {
        // Shaxsiy akkaunt: login + parol (+ 2FA kodi). Noma'lum login va noto'g'ri parol — bir xil javob.
        const u = users.byLogin(login);
        if (!pw || !u || u.disabled || !authUsers.verifyPassword(pw, u.pass_hash)) return fail('bad_password', login);
        if (u.totp_on) {
          if (!body.code) { tries.get(ip).push(Date.now()); return sendJson(res, 401, { error: 'code_required' }); }
          const k = authUsers.verifyCode(u.totp_secret, body.code, { lastCounter: u.totp_last });
          if (k == null || !users.useCounter(u.id, k)) return fail('bad_code', u.login);
        }
        users.touchLogin(u.id);
        session = { login: u.login, userId: u.id, totp: !!u.totp_on };
      } else {
        // Umumiy parol — faqat hali akkaunt yo'q bo'lsa (yoki ADMIN_LEGACY_LOGIN=1)
        if (!legacyOpen()) return fail(users && users.count() > 0 && !login ? 'login_required' : 'bad_password', login);
        if (!pw || !crypto.timingSafeEqual(hash(pw), passHash)) return fail('bad_password');
        session = { login: 'owner', userId: null, totp: false };
      }
      const tok = crypto.randomBytes(32).toString('hex');
      sessions.set(tok, Object.assign({ exp: Date.now() + SESSION_MS }, session));
      res.setHeader('Set-Cookie', cookie(tok, SESSION_MS / 1000));
      audit(req, 'login', true, '', session.login);
      return sendJson(res, 200, { ok: true, login: session.login });
    }
    if (route === '/logout') {
      const tok = tokenOf(req);
      if (tok && sessions.has(tok)) audit(req, 'logout', true, '');
      if (tok) sessions.delete(tok);
      res.setHeader('Set-Cookie', cookie('', 0));
      return sendJson(res, 200, { ok: true });
    }
    if (route === '/me') {
      const sess = sessionOf(req);
      // accounts — shaxsiy akkauntlar bormi (kirish formasida "Login" maydoni); me — kim kirgan, 2FA yoqilganmi
      const body = { authed: !!sess, siteUrl, accounts: !!(users && users.count() > 0), legacy: legacyOpen() };
      if (sess) body.me = { login: sess.login, personal: !!sess.userId, totp: !!(sess.userId && users && (users.byId(sess.userId) || {}).totp_on) };
      if (body.authed && fx) body.fx = fx.info();          // dollar kursi: narxlar $ va so'mda
      return sendJson(res, 200, body);
    }

    if (!authed(req)) return sendJson(res, 401, { error: 'unauthorized' });
    // Har bir o'zgartiruvchi amal jurnalga: natija kodi bilan (javob yuborilgandan keyin)
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.on('finish', () => audit(req, req.method + ' ' + route.slice(0, 70), res.statusCode < 400));
    }

    if (req.method === 'GET') {
      if (route === '/stats') {
        const pays = accounts.listPayments();
        const ac = accounts.agencyCount();
        const monthStart = Date.parse(today().slice(0, 8) + '01T00:00:00Z');
        return sendJson(res, 200, Object.assign(db.stats(today()), {
          agencies: ac.n || 0, paidAgencies: ac.paid || 0,
          pendingPayments: pays.filter(p => p.status === 'pending').length,
          // Tushum dollarda (tariflar 2026-12-02 dan dollarda); oldingi so'mdagi to'lovlar alohida (UZS)
          revenueMonth: pays.filter(p => p.status === 'paid' && p.currency === 'USD' && p.paidAt >= monthStart).reduce((s, p) => s + p.amount, 0),
          revenueTotal: pays.filter(p => p.status === 'paid' && p.currency === 'USD').reduce((s, p) => s + p.amount, 0),
          revenueMonthUzs: pays.filter(p => p.status === 'paid' && p.currency !== 'USD' && p.paidAt >= monthStart).reduce((s, p) => s + p.amount, 0),
          revenueTotalUzs: pays.filter(p => p.status === 'paid' && p.currency !== 'USD').reduce((s, p) => s + p.amount, 0),
          paymentMode: accounts.mode,
          bot: botStatus ? botStatus() : null          // Telegram bot ishlayaptimi (owner panel → Umumiy)
        }));
      }
      if (route === '/agencies' || route === '/problems') {
        const counts = operators ? operators.countsByAgency() : {};
        const list = accounts.listAgencies().map(a => Object.assign(a, { operators: counts[a.id] || { n: 0, failed: 0 } }));
        return sendJson(res, 200, route === '/agencies' ? { agencies: list } : { problems: agencyProblems(list) });
      }
      if (route === '/operators') {
        if (!operators) return sendJson(res, 503, { error: 'operators_disabled' });
        return sendJson(res, 200, { operators: operators.catalog(), platforms: operators.PLATFORMS });
      }
      // Operatorlarga so'rovlar soni va soatlik limit (server/live/budget.js)
      if (route === '/live-budget') return sendJson(res, 200, live && live.budgetStats ? live.budgetStats() : { settings: null, operators: [] });
      // Qidiruv jurnali: har qidiruv ID'si, har operator — yuborilgan mezon, holat, sahifalar, paketlar hisobi (parol/cookie yo'q)
      if (route === '/live-searches') {
        const id = String(url.searchParams.get('id') || '').replace(/[^a-f0-9+]/g, '').slice(0, 40);
        const limit = Number(url.searchParams.get('limit')) || 50;
        return sendJson(res, 200, { searches: live && live.searchLog ? live.searchLog({ limit, id: id ? id.split('+')[0] : undefined }) : [] });
      }
      // Operator × yo'nalish matritsasi: har katakda oxirgi haqiqiy holat, muvaffaqiyat/xato, paketlar, vaqt (mediana, P95), ulush
      if (route === '/live-coverage') {
        const m = live && live.coverageMatrix ? live.coverageMatrix() : null;
        return m ? sendJson(res, 200, m) : sendJson(res, 503, { error: 'coverage_disabled' });
      }
      // Operatorlarni sinash: joriy ish (yakka / navbat bilan) va oxirgi natijalar
      if (route === '/live-test') {
        if (!liveTester) return sendJson(res, 503, { error: 'live_test_disabled' });
        return sendJson(res, 200, liveTester.status());
      }
      if (route === '/agencies/operators') {
        const aid = url.searchParams.get('id') || '';
        if (!operators || !accounts.agency(aid)) return sendJson(res, 404, { error: 'not_found' });
        return sendJson(res, 200, { connections: operators.connections(aid) });
      }
      if (route === '/payments') return sendJson(res, 200, { payments: accounts.listPayments(), details: accounts.payDetails(), ownerChats: accounts.ownerChats() });
      if (route === '/payments/receipt') {
        const r = accounts.receiptOf(url.searchParams.get('id') || '');
        if (!r) return sendJson(res, 404, { error: 'not_found' });
        res.writeHead(200, { 'Content-Type': r.type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.end(require('fs').readFileSync(r.file));
      }
      if (route === '/tariffs') return sendJson(res, 200, { tariffs: accounts.tariffs(false) });
      if (route === '/bookings') return sendJson(res, 200, { bookings: db.listAll(), today: today() });
      if (route === '/admins') return sendJson(res, 200, { admins: users ? users.list() : [], me: (sessionOf(req) || {}).login || '' });
      if (route === '/security') {
        const journal = db && typeof db.adminLogList === 'function' ? db.adminLogList(200) : [];
        return sendJson(res, 200, Object.assign(shield ? shield.view() : { enabled: false, bans: [], events: [], watch: [] }, { you: clientIp(req), audit: journal }));
      }
      if (route === '/history') {
        const h = db.history(url.searchParams.get('id') || '');
        return h ? sendJson(res, 200, { events: h }) : sendJson(res, 404, { error: 'not_found' });
      }
    }
    // Bron holati yozuv id si bo'yicha (bitta taklif kaliti bir nechta firmada bo'lishi mumkin):
    // bekor qilish, qaytarish (yana 'bron so'rovi'), tasdiqlash (operator tasdiqladi)
    if (req.method === 'POST' && (route === '/cancel' || route === '/restore' || route === '/confirm')) {
      const body = await jsonBody(req);
      const id = body && typeof body.id === 'string' && body.id.length <= 64 ? body.id : '';
      if (!id) return sendJson(res, 400, { error: 'bad_request' });
      const b = db.setBookingStatus(id, route.slice(1), 'admin');
      if (b === 'conflict') return sendJson(res, 409, { error: 'active_exists' });
      if (!b) return sendJson(res, 409, { error: 'no_change' });
      notify(route === '/cancel' ? 'cancelled' : route === '/restore' ? 'restored' : 'confirmed', b.agencyId);
      return sendJson(res, 200, { booking: b });
    }

    // Admin akkauntlari va 2FA
    if (req.method === 'POST' && route.startsWith('/admins/') && users) {
      const body = await jsonBody(req);
      if (!body) return sendJson(res, 400, { error: 'bad_request' });
      const me = sessionOf(req);
      // Tekshiruv xatosi 403 (401 emas): panel sessiyani tugagan deb o'ylamasin
      const denied = () => { const error = confirmSelf(req, body); if (error) sendJson(res, 403, { error }); return !!error; };
      if (route === '/admins/create') {
        if (!authUsers.validLogin(body.login)) return sendJson(res, 400, { error: 'bad_login' });
        if (!authUsers.validPassword(body.password)) return sendJson(res, 400, { error: 'weak_admin_password' });
        if (users.byLogin(body.login)) return sendJson(res, 409, { error: 'login_taken' });
        if (denied()) return;
        const id = users.create(body.login, authUsers.hashPassword(body.password));
        // Umumiy parol bilan kirgan sessiya birinchi akkaunt yaratilgach ham shu safar ishlab turadi (o'zini bloklamasin)
        return sendJson(res, 200, { admins: users.list(), created: id });
      }
      const target = Number(body.id) || (me && me.userId) || 0;
      const u = target ? users.byId(target) : null;
      if (route === '/admins/password') {
        if (!u) return sendJson(res, 404, { error: 'not_found' });
        if (!authUsers.validPassword(body.password)) return sendJson(res, 400, { error: 'weak_admin_password' });
        if (denied()) return;
        users.setPassword(u.id, authUsers.hashPassword(body.password));
        dropSessions(u.id, tokenOf(req));                   // parol almashdi — shu akkauntning boshqa sessiyalari tugaydi
        return sendJson(res, 200, { admins: users.list() });
      }
      if (route === '/admins/disable') {
        if (!u) return sendJson(res, 404, { error: 'not_found' });
        const off = body.disabled !== false;
        if (off && users.count() <= 1 && !u.disabled) return sendJson(res, 409, { error: 'last_admin' });
        if (off && me && me.userId === u.id) return sendJson(res, 409, { error: 'self' });
        if (denied()) return;
        users.setDisabled(u.id, off);
        if (off) dropSessions(u.id);
        return sendJson(res, 200, { admins: users.list() });
      }
      if (route === '/admins/totp/reset') {
        if (!u) return sendJson(res, 404, { error: 'not_found' });
        if (denied()) return;
        users.setTotp(u.id, '', false);
        return sendJson(res, 200, { admins: users.list() });
      }
      // 2FA ni yoqish — faqat o'zi uchun: avval sir (ilovaga kiritiladi), keyin ilova bergan kod bilan tasdiq
      if (route === '/admins/totp/start') {
        if (!me || !me.userId) return sendJson(res, 409, { error: 'personal_only' });
        if (denied()) return;
        const secret = authUsers.newSecret();
        pendingTotp.set(me.userId, { secret, exp: Date.now() + 10 * 60000 });
        return sendJson(res, 200, { secret, uri: authUsers.otpauthUri(me.login, secret) });
      }
      if (route === '/admins/totp/confirm') {
        if (!me || !me.userId) return sendJson(res, 409, { error: 'personal_only' });
        const p = pendingTotp.get(me.userId);
        if (!p || p.exp < Date.now()) return sendJson(res, 409, { error: 'no_pending' });
        const k = authUsers.verifyCode(p.secret, body.code);
        if (k == null) return sendJson(res, 400, { error: 'bad_code' });
        pendingTotp.delete(me.userId);
        users.setTotp(me.userId, p.secret, true);
        users.useCounter(me.userId, k);
        me.totp = true;
        return sendJson(res, 200, { admins: users.list() });
      }
      return sendJson(res, 404, { error: 'not_found' });
    }

    if (req.method === 'POST') {
      const body = await jsonBody(req);
      if (!body) return sendJson(res, 400, { error: 'bad_request' });
      const id = typeof body.id === 'string' ? body.id : '';
      // Muvaffaqiyatli bo'lsa — saytdagi firma sahifasi ham tarif holatini darhol yangilaydi
      const done = (r, err) => {
        if (!r) return sendJson(res, 404, { error: err || 'not_found' });
        if (route !== '/agencies/update') notify('account', route.startsWith('/agencies/') ? id : undefined);
        return sendJson(res, 200, typeof r === 'object' ? r : { ok: true });
      };

      if (route === '/security/ban' || route === '/security/unban') {
        const ip = typeof body.ip === 'string' ? body.ip.trim() : '';
        if (!shield || !IP_RE.test(ip)) return sendJson(res, 400, { error: 'bad_ip' });
        if (route === '/security/unban') return shield.unban(ip) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'not_found' });
        if (ip === clientIp(req)) return sendJson(res, 400, { error: 'self_ban' });          // o'zini bloklab qo'ymasin
        const minutes = Math.max(1, Math.min(525600, Math.round(Number(body.minutes) || 1440)));
        const r = shield.ban(ip, String(body.reason || 'admin').slice(0, 100), minutes, true);
        return r ? sendJson(res, 200, r) : sendJson(res, 400, { error: 'exempt_ip' });
      }
      if (route === '/agencies') {
        const r = accounts.createAgency(body, 'admin');
        return r.error ? sendJson(res, 400, r) : sendJson(res, 201, r);
      }
      // Yakka test / navbat bilan sinash: { items: [{ op, country, date, dateTo?, nights, adults, children?, from? }] }.
      // Bir vaqtda bitta ish — ikkinchi bosish (yoki ikki marta bosish) yangi so'rov yubormaydi: 409 va joriy ish
      if (route === '/live-test') {
        if (!liveTester) return sendJson(res, 503, { error: 'live_test_disabled' });
        const r = liveTester.start(body.items);
        if (r.error === 'busy') return sendJson(res, 409, r);
        return r.error ? sendJson(res, 400, { error: r.error }) : sendJson(res, 202, r);
      }
      if (route === '/live-budget') {
        const limit = Math.round(Number(body.limit));
        if (!live || !live.setOperatorLimit || !/^[a-z0-9-]{1,40}$/.test(id) || !(limit > 0)) return sendJson(res, 400, { error: 'bad_request' });
        return sendJson(res, 200, { id, limit: live.setOperatorLimit(id, limit) });
      }
      // ---- Operatorlar katalogi va firma kabinetlari (parol javobga hech qachon qaytmaydi) ----
      if (route.startsWith('/operators') || route.startsWith('/agencies/operators/')) {
        if (!operators) return sendJson(res, 503, { error: 'operators_disabled' });
        const opId = typeof body.operatorId === 'string' ? body.operatorId : '';
        if (route === '/operators') {
          const r = operators.addOperator(body);
          return r.error ? sendJson(res, 400, r) : sendJson(res, 201, r);
        }
        if (route === '/operators/update') {
          const r = operators.updateOperator(id, body);
          return r ? sendJson(res, 200, { operator: r }) : sendJson(res, 404, { error: 'not_found' });
        }
        if (route === '/operators/delete') return operators.removeOperator(id) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'not_found' });
        if (route === '/agencies/operators/connect') {
          const r = operators.connect(id, opId, body.login, body.password);
          return r.error ? sendJson(res, r.error === 'not_found' ? 404 : 400, { error: r.error }) : sendJson(res, 200, r);
        }
        if (route === '/agencies/operators/check') {
          const r = await operators.check(id, opId);
          return r ? sendJson(res, 200, { connection: r }) : sendJson(res, 404, { error: 'not_found' });
        }
        if (route === '/agencies/operators/disconnect') return operators.disconnect(id, opId) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'not_found' });
      }
      if (route === '/agencies/update') return done(accounts.updateAgency(id, body), 'bad_request');
      if (route === '/agencies/reset') {
        // Owner o'zi yozgan parol (bo'sh — avtomatik); signOut — firmani hamma qurilmalardan chiqarish
        const pw = accounts.resetPassword(id, { password: typeof body.password === 'string' ? body.password : '', signOut: body.signOut === true });
        if (pw && pw.error) return sendJson(res, 400, { error: pw.error });
        return done(pw && { password: pw });
      }
      if (route === '/agencies/status') return done(accounts.setAgencyStatus(id, body.status));
      if (route === '/agencies/extend') {
        const pid = accounts.createPayment(id, String(body.tariff || ''), 'manual', 'admin');
        return done(pid && accounts.confirmPayment(pid), 'bad_tariff');
      }
      if (route === '/payments/confirm') return done(accounts.confirmPayment(id, 'panel'), 'no_change');
      if (route === '/payments/cancel') return done(accounts.cancelPayment(id, body.reason, 'panel'), 'no_change');
      // To'lov rekvizitlari (firmaga ko'rinadi) va owner Telegramini ulash (chek keladi, botda tasdiqlash)
      if (route === '/payments/details') return sendJson(res, 200, { details: accounts.setPayDetails(body) });
      if (route === '/payments/telegram-code') return sendJson(res, 200, { code: accounts.ownerCode(), bot: botStatus ? botStatus().username : '' });
      if (route === '/payments/telegram-unlink') return accounts.removeOwnerChat(id) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'not_found' });
      if (route === '/tariffs') {
        const price = Math.round(Number(body.price));
        // Narx dollarda (butun son); so'mdagi katta son adashib yozilmasin — $100 000 dan oshmaydi
        if (!isFinite(price) || price < 0 || price > 100000) return sendJson(res, 400, { error: 'bad_price' });
        return done(accounts.setTariff(id, price, body.active !== false));
      }
    }
    return sendJson(res, 404, { error: 'not_found' });
  }

  // Muddati o'tgan sessiyalarni tozalash
  setInterval(() => { const now = Date.now(); sessions.forEach((s, tok) => { if (s.exp < now) sessions.delete(tok); }); }, 600000).unref();

  // authed — agentlar API'si (/api/admin/agents) ham shu admin sessiyasi bilan himoyalanadi
  return { handle, get enabled() { return !!password || !!(users && users.count() > 0); }, authed: (req) => authed(req), who: (req) => (sessionOf(req) || {}).login || null };
}

module.exports = { createAdminApi, agencyProblems };
