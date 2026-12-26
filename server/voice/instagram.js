/*
 * Instagram Direct -> ariza. Har firmaning o'z professional akkaunti va kaliti bor (panel -> Arizalar -> Instagram).
 * Xabarlar Conversations API orqali har 30 soniyada o'qiladi: webhook, HTTPS manzil kerak emas, kompyuterda ham ishlaydi.
 * Kalit bazada shifrlangan (secret-box), 60 kun amal qiladi, haftada bir o'zi yangilanadi.
 * Hujjat: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login
 */
'use strict';

const HOST = 'https://graph.instagram.com';
const API = HOST + '/v26.0';
const POLL_MS = 30000;
const REFRESH_MS = 7 * 86400000;
const when = (v) => (/^\d+$/.test(String(v)) ? Number(v) * (Number(v) < 1e11 ? 1000 : 1) : Date.parse(v)) || 0;      // ISO yoki Unix vaqti

function createInstagram({ db, accounts, box, onChat, fetchImpl = globalThis.fetch, now = Date.now, log = console, pollMs = POLL_MS }) {
  const q = {
    all: db.raw.prepare('SELECT * FROM ig_accounts'),
    get: db.raw.prepare('SELECT * FROM ig_accounts WHERE agency_id = ?'),
    put: db.raw.prepare(`INSERT INTO ig_accounts (agency_id, ig_id, username, token, reply, since, refreshed_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(agency_id) DO UPDATE SET since = CASE WHEN ig_id = excluded.ig_id THEN since ELSE excluded.since END,
        ig_id = excluded.ig_id, username = excluded.username, token = excluded.token, reply = excluded.reply, refreshed_at = excluded.refreshed_at, error = ''`),
    since: db.raw.prepare("UPDATE ig_accounts SET since = ?, error = '' WHERE agency_id = ? AND token = ?"),
    token: db.raw.prepare('UPDATE ig_accounts SET token = ?, refreshed_at = ? WHERE agency_id = ? AND token = ?'),
    error: db.raw.prepare('UPDATE ig_accounts SET error = ? WHERE agency_id = ? AND token = ?'),
    del: db.raw.prepare('DELETE FROM ig_accounts WHERE agency_id = ?')
  };
  const seen = new Map();                 // agency_id -> `since` soniyasida ko'rilgan xabarlar (vaqt aniqligi 1 soniya)

  async function api(token, path, params, body) {
    const url = (path.startsWith('http') ? path : API + path) + '?' + new URLSearchParams(Object.assign({}, params, body ? {} : { access_token: token }));
    const res = await fetchImpl(url, Object.assign({ signal: AbortSignal.timeout(15000) },
      body && { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    const data = await res.json().catch(() => ({}));
    if (res.ok && !data.error) return data;
    const code = data.error && data.error.code;                                  // 190 — kalit eskirgan yoki bekor qilingan, 10/200 — ruxsat yo'q
    throw Object.assign(new Error('Instagram ' + res.status + ' code ' + code), { kind: code === 190 ? 'token' : code === 10 || code === 200 ? 'permission' : 'network' });
  }

  const view = (agencyId) => { const a = q.get.get(agencyId); return a ? { username: a.username, reply: !!a.reply, error: a.error } : null; };

  async function connect(agencyId, body) {
    if (body.disconnect === true) { q.del.run(agencyId); seen.delete(agencyId); return [200, { ok: true }]; }
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!/^[\w.|-]{20,1000}$/.test(token)) return [400, { error: 'ig_token' }];
    try {
      const me = await api(token, '/me', { fields: 'user_id,username' }), a = Array.isArray(me.data) ? me.data[0] : me;
      if (!a || !a.user_id || !a.username) return [400, { error: 'ig_token' }];
      await api(token, '/me/conversations', { platform: 'instagram', limit: 1 });      // xabarlarni o'qish ruxsati bormi — hozir bilinsin
      q.put.run(agencyId, String(a.user_id), String(a.username), box().seal(token), body.reply === true ? 1 : 0, now(), now());
      return [200, { ok: true }];
    } catch (e) { return [e.kind === 'network' ? 502 : 400, { error: 'ig_' + (e.kind || 'network') }]; }
  }

  async function read(a) {
    let token = box().open(a.token), sealed = a.token;
    if (!token) throw Object.assign(new Error('kalit ochilmadi'), { kind: 'token' });
    if (now() - a.refreshed_at > REFRESH_MS) {
      const r = await api(token, HOST + '/refresh_access_token', { grant_type: 'ig_refresh_token' });
      if (r.access_token) { token = r.access_token; const s = box().seal(token); q.token.run(s, now(), a.agency_id, sealed); sealed = s; }
    }
    const known = seen.get(a.agency_id);
    const fresh = (m) => when(m.created_time) > a.since || (!!known && when(m.created_time) === a.since && !known.has(m.id));
    // Avval hammasi o'qiladi, keyin yoziladi: yarmida aloqa uzilsa, keyingi safar xabarlar ikki marta tushmaydi
    const list = await api(token, '/me/conversations', { platform: 'instagram', fields: 'id,updated_time', limit: 50 }), found = [];
    for (const c of (list.data || []).filter(c => when(c.updated_time) >= a.since)) {
      const r = await api(token, '/' + encodeURIComponent(c.id), { fields: 'messages' });
      for (const m of ((r.messages && r.messages.data) || []).slice(0, 20).filter(fresh)) {
        try { found.push(await api(token, '/' + encodeURIComponent(m.id), { fields: 'id,created_time,from,to,message' })); }
        catch (e) { if (e.kind !== 'network') throw e; log.error('[instagram] xabar o\'qilmadi:', e.message); }      // o'chirilgan xabar
      }
    }
    if (!q.get.get(a.agency_id)) return;                                         // shu orada uzildi
    found.sort((x, y) => when(x.created_time) - when(y.created_time));
    const asks = [];
    for (const m of found) {
      const from = m.from || {};
      if (!m.message || !from.id || String(from.id) === a.ig_id || from.username === a.username) continue;      // firmaning o'z javoblari
      const lead = onChat({ agencyId: a.agency_id, source: 'instagram', chatRef: 'ig:' + from.id, name: '', contact: from.username ? '@' + from.username : '', text: m.message });
      if (lead && lead.ask && a.reply) asks.push({ recipient: { id: from.id }, message: { text: lead.ask } });
    }
    const last = found.length ? Math.max(a.since, when(found[found.length - 1].created_time)) : a.since;
    seen.set(a.agency_id, new Set([...(last === a.since && known ? known : []), ...found.filter(m => when(m.created_time) === last).map(m => m.id)]));
    q.since.run(last, a.agency_id, sealed);
    for (const body of asks) await api(token, '/me/messages', {}, body).catch(e => log.error('[instagram] javob yuborilmadi:', e.message));
  }

  // shortcut: firmalar navbat bilan o'qiladi, ~50 ta akkauntdan keyin parallel qilish yoki webhook'ka o'tish kerak
  let busy = false;
  async function poll() {
    if (busy) return;
    busy = true;
    try {
      for (const a of q.all.all()) {
        if (a.error === 'token' || a.error === 'permission') continue;           // firma qayta ulaguncha
        const agency = accounts.agency(a.agency_id);
        if (!agency || !accounts.isActive(agency)) continue;
        try { await read(a); }
        catch (e) { q.error.run(e.kind || 'network', a.agency_id, a.token); log.error('[instagram] @' + a.username + ':', e.message); }
      }
    } finally { busy = false; }
  }
  const timer = pollMs ? setInterval(() => poll().catch(e => log.error('[instagram]', e.message)), pollMs) : null;
  if (timer) timer.unref();

  return { view, connect, poll };
}

module.exports = { createInstagram };
