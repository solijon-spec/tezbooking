/*
 * TezBooking — operatorlar katalogi va tur firmalarning o'z operator kabinetlari.
 *
 * Har bir tur firmaning operatorlar bilan o'z shartnomasi va o'z kabinet logini bor. Admin firmaga operatorni ulaydi:
 *   operator + login + parol  ->  firma qidirganda shu operator FIRMANING O'Z kabineti orqali qidiriladi (shartnoma narxlari),
 *                                 natija faqat o'sha firmaga ko'rinadi (server/live/index.js → ctx.agency).
 *
 * Katalog:
 *   - kodga kiritilgan operatorlar (server/live/index.js → OPERATORS): Prestige, Kompas, Pegas, Asialuxe ...
 *   - admin qo'shgan operatorlar (operators jadvali):
 *       platform = samo   — SAMO-Tour Online sayti (…/search_tour). Bitta ulagich hammasiga: qo'shilgan zahoti qidiruvga ulanadi.
 *       platform = other  — boshqa tizim. Qidiruvga ulanmaydi (ulagich yozilmaguncha): firma uchun sayt havolasi va login saqlanadi,
 *                           agent operator saytiga o'zi kiradi. Bu haqda admin panelda ochiq yoziladi.
 *
 * Parollar: faqat shifrlangan (server/secret-box.js). Hech qachon API javobiga, logga yoki xato matniga chiqmaydi.
 */
'use strict';

const crypto = require('crypto');
const { verifyLogin, SEARCHABLE_PLATFORMS } = require('./live');
const { browserFetch } = require('./agent-bridge');

const PLATFORMS = ['samo', 'other'];
const COLORS = ['#0F766E', '#7C3AED', '#B45309', '#BE185D', '#1D4ED8', '#15803D', '#C2410C', '#4D7C0F', '#0369A1', '#9333EA'];
const MAX_FIELD = 200;

const cleanText = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max);

// Faqat HTTPS, ochiq internet manzili (IP, localhost, login:parol@ ... emas). Qidiruvdagi tarmoq himoyasi (safe-http) baribir alohida tekshiradi.
function cleanUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch (e) { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) || host === 'localhost' || host.endsWith('.local')) return null;
  return u;
}

function slug(name) {
  const map = { "o'": 'o', "g'": 'g', 'ʻ': '', "'": '' };
  let s = String(name).toLowerCase();
  Object.keys(map).forEach(k => { s = s.split(k).join(map[k]); });
  return s.normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'operator';
}

function createOperatorLinks({ db, box, live, accounts, bridge = null, verify = verifyLogin, now = Date.now }) {
  const raw = db.raw;
  const q = {
    custom: raw.prepare('SELECT * FROM operators ORDER BY name'),
    customOne: raw.prepare('SELECT * FROM operators WHERE id = ?'),
    insertOp: raw.prepare(`INSERT INTO operators (id, name, platform, site_url, search_url, login_only, enabled, color, created_at, updated_at)
                           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`),
    updateOp: raw.prepare('UPDATE operators SET name = ?, login_only = ?, enabled = ?, updated_at = ? WHERE id = ?'),
    deleteOp: raw.prepare('DELETE FROM operators WHERE id = ?'),
    links: raw.prepare('SELECT * FROM agency_operators WHERE agency_id = ? ORDER BY operator_id'),
    link: raw.prepare('SELECT * FROM agency_operators WHERE agency_id = ? AND operator_id = ?'),
    linkCounts: raw.prepare('SELECT operator_id, COUNT(*) AS n FROM agency_operators GROUP BY operator_id'),
    agencyCounts: raw.prepare("SELECT agency_id, COUNT(*) AS n, SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed FROM agency_operators GROUP BY agency_id"),
    upsert: raw.prepare(`INSERT INTO agency_operators (agency_id, operator_id, login, secret, status, error, checked_at, created_at, updated_at)
                         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)
                         ON CONFLICT(agency_id, operator_id) DO UPDATE SET login = excluded.login, secret = excluded.secret,
                           status = excluded.status, error = NULL, checked_at = NULL, updated_at = excluded.updated_at`),
    setLogin: raw.prepare("UPDATE agency_operators SET login = ?, status = ?, error = NULL, checked_at = NULL, updated_at = ? WHERE agency_id = ? AND operator_id = ?"),
    setStatus: raw.prepare('UPDATE agency_operators SET status = ?, error = ?, checked_at = ? WHERE agency_id = ? AND operator_id = ?'),
    unlink: raw.prepare('DELETE FROM agency_operators WHERE agency_id = ? AND operator_id = ?'),
    unlinkOp: raw.prepare('DELETE FROM agency_operators WHERE operator_id = ?'),
    agenciesOf: raw.prepare('SELECT DISTINCT agency_id FROM agency_operators WHERE operator_id = ?')
  };

  // ---------- Katalog ----------
  const originOf = (url) => { try { return new URL(url).origin + '/'; } catch (e) { return ''; } };
  // Kodga kiritilgan operatorlar: o'chirib / tahrirlab bo'lmaydi
  function builtins() {
    return live.OPERATORS.map(op => ({
      id: op.id, name: op.name || op.id, platform: op.adapter || 'samo', site: op.site || originOf(op.search), searchUrl: op.search,
      loginOnly: !!op.loginOnly, enabled: true, builtin: true
    }));
  }
  const customView = (r) => ({
    id: r.id, name: r.name, platform: r.platform, site: r.site_url, searchUrl: r.search_url || '', loginOnly: !!r.login_only,
    enabled: !!r.enabled, builtin: false, color: r.color, createdAt: r.created_at
  });
  function catalog() {
    const counts = new Map(q.linkCounts.all().map(r => [r.operator_id, r.n]));
    return builtins().concat(q.custom.all().map(customView))
      .map(op => Object.assign(op, { searchable: SEARCHABLE_PLATFORMS.has(op.platform) && op.enabled, agencies: counts.get(op.id) || 0 }));
  }
  const findOp = (id) => catalog().find(op => op.id === id) || null;

  // Qidiruv uchun (server/live/index.js → extraOperators): admin qo'shgan, yoqilgan va ulagichi bor operatorlar
  function extraOperators() {
    return q.custom.all().filter(r => r.enabled && SEARCHABLE_PLATFORMS.has(r.platform)).map(r => ({
      id: r.id, name: r.name, search: r.search_url, adapter: r.platform, loginOnly: !!r.login_only, site: r.site_url, custom: true
    }));
  }

  function addOperator(input) {
    const name = cleanText(input && input.name, 60);
    if (name.length < 2) return { error: 'bad_name' };
    const platform = PLATFORMS.includes(input.platform) ? input.platform : null;
    if (!platform) return { error: 'bad_platform' };
    const u = cleanUrl(input.url);
    if (!u) return { error: 'bad_url' };
    let site = u.origin + '/', search = null;
    if (platform === 'samo') {
      // SAMO: qidiruv sahifasi …/search_tour (kiritilgan manzil kabinet yoki bosh sahifa bo'lsa ham)
      const base = u.pathname.replace(/\/(search_tour|search_hotel|tickets|cl_refer)?\/?$/, '');
      search = u.origin + base + '/search_tour';
    } else {
      site = u.origin + u.pathname;
    }
    const known = new Set(catalog().map(op => op.id));
    if (catalog().some(op => op.site && originOf(op.site) === u.origin + '/')) return { error: 'duplicate_site' };
    let id = 'c-' + slug(name), n = 2;
    while (known.has(id)) id = 'c-' + slug(name).slice(0, 26) + '-' + n++;
    const color = COLORS[crypto.createHash('sha1').update(id).digest()[0] % COLORS.length];
    const t = now();
    // Sukut bo'yicha faqat firma logini bilan (ochiq qidiruvni admin alohida yoqadi — operator saytiga ortiqcha yuk tushmasin)
    q.insertOp.run(id, name, platform, site, search, input.open === true ? 0 : 1, color, t, t);
    return { operator: findOp(id) };
  }

  function updateOperator(id, input) {
    const r = q.customOne.get(id);
    if (!r) return null;
    const name = input.name != null ? cleanText(input.name, 60) : r.name;
    if (name.length < 2) return null;
    const loginOnly = input.open == null ? r.login_only : (input.open === true ? 0 : 1);
    const enabled = input.enabled == null ? r.enabled : (input.enabled ? 1 : 0);
    q.updateOp.run(name, loginOnly, enabled, now(), id);
    q.agenciesOf.all(id).forEach(a => live.forgetAgency(a.agency_id, id));
    return findOp(id);
  }

  // Faqat admin qo'shgan operator; unga ulangan firmalarning loginlari ham o'chiriladi
  function removeOperator(id) {
    if (!q.customOne.get(id)) return null;
    const agencies = q.agenciesOf.all(id);
    db.tx(() => { q.unlinkOp.run(id); q.deleteOp.run(id); });
    agencies.forEach(a => live.forgetAgency(a.agency_id, id));
    return true;
  }

  // ---------- Firma kabinetlari ----------
  const linkView = (r, op) => ({
    operatorId: r.operator_id, name: op ? op.name : r.operator_id, platform: op ? op.platform : 'other',
    site: op ? op.site : '', searchable: !!(op && op.searchable), enabled: !!(op && op.enabled),
    login: r.login, status: r.status, error: r.error || '', checkedAt: r.checked_at || null, updatedAt: r.updated_at
  });
  function connections(agencyId) {
    const cat = new Map(catalog().map(op => [op.id, op]));
    return q.links.all(agencyId).map(r => linkView(r, cat.get(r.operator_id)));
  }
  // Admin "Tur firmalar" jadvali uchun: firma -> { n, failed }
  function countsByAgency() {
    const m = {};
    q.agencyCounts.all().forEach(r => { m[r.agency_id] = { n: r.n, failed: r.failed || 0 }; });
    return m;
  }

  // password bo'sh va ulanish bor bo'lsa — faqat login almashadi (eski parol qoladi)
  function connect(agencyId, operatorId, login, password) {
    if (!accounts.agency(agencyId)) return { error: 'not_found' };
    const op = findOp(operatorId);
    if (!op) return { error: 'bad_operator' };
    const l = cleanText(login, MAX_FIELD);
    if (!l) return { error: 'bad_login' };
    const pw = typeof password === 'string' ? password : '';
    if (pw.length > MAX_FIELD || /[\u0000-\u001f]/.test(pw)) return { error: 'bad_password' };
    const existing = q.link.get(agencyId, operatorId);
    const status = op.searchable ? 'pending' : 'manual';
    const t = now();
    if (!pw) {
      if (!existing) return { error: 'bad_password' };
      q.setLogin.run(l, status, t, agencyId, operatorId);
    } else {
      q.upsert.run(agencyId, operatorId, l, box.seal(pw), status, t, t);
    }
    live.forgetAgency(agencyId, operatorId);
    return { connection: connections(agencyId).find(c => c.operatorId === operatorId) };
  }

  function disconnect(agencyId, operatorId) {
    if (!q.link.get(agencyId, operatorId)) return null;
    q.unlink.run(agencyId, operatorId);
    live.forgetAgency(agencyId, operatorId);
    return true;
  }

  // Operator obyekti (qidiruv ulagichi uchun) + firmaning login/paroli. Parol ochilmasa (kalit almashgan) — null
  function opWithCreds(agencyId, row, op) {
    const password = box.open(row.secret);
    if (password == null) return null;
    return {
      id: op.id, name: op.name, search: op.searchUrl, adapter: op.platform, loginOnly: true, site: op.site,
      creds: Object.freeze({ login: row.login, password }), authKey: 'a:' + agencyId + ':' + op.id
    };
  }

  // Login/parolni operator saytida tekshirish (bir marta kirish). Natija bazaga yoziladi
  async function check(agencyId, operatorId) {
    const row = q.link.get(agencyId, operatorId);
    if (!row) return null;
    const op = findOp(operatorId);
    let status, error = null;
    if (!op || !op.searchable) { status = 'manual'; }
    else {
      const full = opWithCreds(agencyId, row, op);
      if (!full) { status = 'failed'; error = 'key_lost'; }
      else {
        const r = await verify(full, full.creds);
        status = r.ok ? 'ok' : 'failed';
        error = r.ok ? null : r.error;
      }
    }
    q.setStatus.run(status, error, now(), agencyId, operatorId);
    live.forgetAgency(agencyId, operatorId);         // yangi natija bilan qayta kirilsin
    return connections(agencyId).find(c => c.operatorId === operatorId);
  }

  // Saytdagi qidiruv uchun (server/live → handle ctx.agency). Paroli noto'g'ri deb tasdiqlangan kabinet qidirilmaydi
  // (operator hisobni bloklab qo'ymasin) — admin yangi parol kiritguncha.
  function agencyContext(agencyId) {
    const rows = q.links.all(agencyId);
    if (!rows.length) return null;
    // Kengaytma ulangan bo'lsa — qidiruv firmaning o'z brauzeri orqali ketadi (o'z login qilingan sessiyasi).
    // sig'ga kengaytma holatini ham qo'shamiz: ulanish o'zgarsa kesh yangilansin.
    const viaExt = !!(bridge && bridge.connected(agencyId));
    const sig = rows.map(r => r.operator_id + '.' + r.updated_at).join(',') + (viaExt ? '|ext' : '');
    return {
      id: agencyId,
      sig: crypto.createHash('sha1').update(sig).digest('hex').slice(0, 12),
      ops: () => {
        const transport = viaExt ? browserFetch(bridge, agencyId) : null;
        const cat = new Map(catalog().map(op => [op.id, op]));
        return q.links.all(agencyId).map(r => {
          const op = cat.get(r.operator_id);
          if (!op || !op.searchable) return null;
          // Server-login "auth_failed" bo'lsa o'tkazib yuboramiz — lekin kengaytma orqali login brauzerda bo'ladi,
          // shuning uchun transport bor bo'lsa bu cheklov qo'llanmaydi.
          if (!transport && r.status === 'failed' && r.error === 'auth_failed') return null;
          const full = opWithCreds(agencyId, r, op);
          if (full && transport) { full.transport = transport; full.agencyId = agencyId; }
          return full;
        }).filter(Boolean);
      }
    };
  }

  return {
    PLATFORMS, catalog, extraOperators, addOperator, updateOperator, removeOperator,
    connections, countsByAgency, connect, disconnect, check, agencyContext
  };
}

module.exports = { createOperatorLinks, cleanUrl };
