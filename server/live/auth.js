'use strict';

/*
 * Operator kabinetiga kirish sessiyalari (SAMO, Pegas, Asialuxe — har biri o'z logon funksiyasi bilan).
 *   session(op, signal) -> sessiya qiymati (cookie yoki token) | '' (login yo'q yoki kirib bo'lmadi)
 * - bir vaqtdagi qidiruvlar bitta kirishni kutadi (operatorga parallel login yuborilmaydi);
 * - sessiya ttlMs davomida qayta ishlatiladi; operator sessiyani yopsa — expire(id), keyingi qidiruvda qayta kiriladi;
 * - parol qabul qilinmasa (LIVE_AUTH_FAILED / LIVE_AUTH_NO_FORM) — retryMs davomida qayta urinilmaydi (hisob bloklanmasin);
 * - holat (status) parolsiz: none | pending | authenticated | failed.
 *
 * Tur firmaning o'z kabineti (admin panel → Tur firmalar → Operatorlar): op.creds = { login, password } va
 * op.authKey = 'a:<firma>:<operator>'. Bunday sessiya faqat o'sha firmaniki — boshqa firma yoki .env logini bilan aralashmaydi.
 * op.creds bo'lmasa — avvalgidek .env dagi OPERATOR_<ID>_LOGIN / _PASSWORD.
 */

const { credentialsFor } = require('./credentials');

const DENIED = new Set(['LIVE_AUTH_FAILED', 'LIVE_AUTH_NO_FORM']);
const authError = (code) => Object.assign(new Error('supplier login failed'), { code });

function createAuth({ logon, ttlMs = 20 * 60000, retryMs = 30 * 60000 }) {
  const state = new Map();   // opId -> { value, at } | { failedAt } | { pending }
  const info = new Map();    // opId -> { status, at, error }

  const credsOf = (op, env) => (op.creds && op.creds.login && op.creds.password ? op.creds : credentialsFor(op.id, env));
  const keyOf = (op) => op.authKey || op.id;

  function session(op, signal, { fetchImpl, env = process.env, now = Date.now } = {}) {
    const creds = credsOf(op, env);
    if (!creds) return Promise.resolve('');
    const k = keyOf(op);
    const a = state.get(k);
    if (a && a.pending) return a.pending;
    if (a && a.value && now() - a.at < ttlMs) return Promise.resolve(a.value);
    if (a && a.failedAt && now() - a.failedAt < retryMs) return Promise.resolve('');
    const pending = Promise.resolve().then(() => logon(op, creds, signal, fetchImpl)).then(value => {
      state.set(k, { value, at: now() });
      info.set(k, { status: 'authenticated', at: now() });
      return value;
    }, error => {
      const denied = !!error && DENIED.has(error.code);
      if (denied) state.set(k, { failedAt: now() });
      else state.delete(k);                     // tarmoq xatosi — keyingi qidiruvda yana urinadi
      info.set(k, { status: 'failed', at: now(), error: denied ? 'auth_failed' : 'auth_unavailable' });
      return '';
    });
    state.set(k, { pending });
    return pending;
  }

  // id — operator id (.env logini) yoki firma kaliti 'a:<firma>:<operator>'
  function status(id, env = process.env) {
    if (!String(id).startsWith('a:') && !credentialsFor(id, env)) return { status: 'none' };
    const current = info.get(id);
    return current ? Object.assign({}, current) : { status: 'pending' };
  }

  // Operator sessiyani yopdi (401, "session closed") — keyingi so'rovda qayta kirish. op yoki kalit
  function expire(opOrKey) {
    const k = typeof opOrKey === 'string' ? opOrKey : keyOf(opOrKey);
    const a = state.get(k);
    if (a && a.value) state.delete(k);
  }

  // reset('prestige') — .env sessiyasi; reset('a:<firma>:') — shu prefiksli barcha sessiyalar; reset() — hammasi
  function reset(id) {
    if (!id) { state.clear(); info.clear(); return; }
    if (id.endsWith(':')) {
      [...state.keys()].filter(k => k.startsWith(id)).forEach(k => state.delete(k));
      [...info.keys()].filter(k => k.startsWith(id)).forEach(k => info.delete(k));
      return;
    }
    state.delete(id); info.delete(id);
  }

  return { session, status, expire, reset };
}

// Cookie'larni birlashtirish: eski "a=1; b=2" + yangi Set-Cookie qatorlari (bir xil nom — yangisi)
function mergeCookies(cookie, setCookies) {
  const jar = new Map();
  const put = (pair) => {
    const kv = String(pair).trim();
    const i = kv.indexOf('=');
    if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
  };
  String(cookie || '').split(';').forEach(put);
  (setCookies || []).forEach(line => put(String(line).split(';')[0]));
  return [...jar].map(([name, value]) => name + '=' + value).join('; ');
}
const setCookiesOf = (r) => (r.headers && r.headers.getSetCookie ? r.headers.getSetCookie() : []);

module.exports = { createAuth, authError, mergeCookies, setCookiesOf, DENIED };
