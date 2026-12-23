/*
 * TezBooking — SAMO-Tour Online ulagichi (operatorning "Поиск тура" sahifasi).
 *
 * Ko'p tur operatorlar (Prestige, Kazunion, Selfie, Savtour, Vietratour, ...) SAMO tizimida ishlaydi va
 * "Поиск тура" sahifasi agentliklar uchun ochiq. Bu ulagich o'sha sahifa brauzerga beradigan so'rovni yuboradi
 * (samo_action=PRICES) va javobdagi narx qatorlarini o'qiydi. Hech qanday himoya chetlab o'tilmaydi.
 *
 * Agentlik kabineti: .env da operator logini bo'lsa (server/live/credentials.js), qidiruvdan oldin agentlikning
 * o'z login/paroli bilan oddiy kirish formasi orqali kiriladi (samo_action=logon) va qidiruv kabinet sessiyasida bajariladi.
 * Kirib bo'lmasa (noto'g'ri parol) — 30 daqiqa qayta urinilmaydi (hisob bloklanmasin), qidiruv ochiq sahifa orqali davom etadi.
 *
 * Operator API kalitini bergach, shu fayl o'rniga rasmiy SAMO export API'si ulanadi — natija formati o'zgarmaydi.
 *
 *   search(op, { country, date, nights, adults, childAges, from })  ->  { offers: [...], note }
 *   offer = { opId, hotelKey, hotel, stars, city, tour, gds, dep (uchish, daqiqa | null), depDate, fromCode, toCode,
 *             checkIn, nights, meal, mealRaw, room, roomKey, mealKey, price (USD), avail: ok|few|req|stop, seats: ok|few|none }
 */
'use strict';

const { createSafeFetch } = require('./safe-http');
const { createAuth, authError, mergeCookies, setCookiesOf } = require('./auth');
const { hotelMatcher, preferSameHotel } = require('./hotel-match');
const { cityMatcher } = require('../../js/cities.js');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Safari/537.36 TezBooking/1.0';
// Bitta operator qidiruvi (barcha sahifalari bilan). FS Travel'ning 1000 qatorli sahifasi sekin tarmoqda 25 s dan oshardi.
const TIMEOUT = Number(process.env.LIVE_TIMEOUT_MS) || 40000;
// Sekin SAMO operatorlari (op.timeoutMs): 2026-12-23 auditida Centrum, Selfie, Prestige har safar 40 s da ABORT_ERR berdi —
// operator sayti javobni 40 s dan kech beradi va TezBooking'da ular hech qachon paket ko'rsatmasdi. Ishchi (live-workers)
// 120 s kutadi, shuning uchun bunday operatorga ko'proq vaqt beriladi; qolganlar 40 s da qoladi.
// Operator id bo'yicha (agentlik op obyekti katalogdan qayta quriladi — qo'shimcha maydonlar tushib qolishi mumkin).
// Malva: 2026-12-23 qayta auditida birinchi urinish 40 s da uzildi, ikkinchisi 27.5 s (1-sahifa 24 s) — chegaraga juda yaqin.
const SLOW_OPS = { centrum: 90000, selfie: 90000, prestige: 90000, malva: 60000 };
// Faqat O'zbekiston tarmog'idan ochiladigan operatorlar. Prestige, Selfie va Centrum bitta UZ xostingida (93.184.162–163.x).
// 2026-12-23: 90 s berilgandan keyin ham serverdan (Contabo, DE) har safar ABORT_ERR; xorijiy bulut brauzeridan ham
// uchala sayt "connection timeout" (ulanishning o'zi yo'q), Kazunion esa o'sha brauzerda ochildi. Demak sayt sekin emas —
// xorijiy IP'ga yopiq. Ular faqat firmaning kengaytmasi orqali ishlaydi (op.transport, firma kompyuteri O'zbekistonda).
// Kengaytmasiz 90 s kutish foydasiz: 15 s da aniq sabab bilan tugaydi. LIVE_DIRECT_UZ=1 — server UZ tarmog'ida bo'lsa.
const UZ_ONLY = new Set(['centrum', 'selfie', 'prestige']);
const UZ_PROBE_MS = 15000;
const unreachable = (op) => !!(op && UZ_ONLY.has(op.id) && !op.transport && process.env.LIVE_DIRECT_UZ !== '1');
const limitOf = (op) => unreachable(op) ? UZ_PROBE_MS
  : Math.min(110000, Math.max(TIMEOUT, Number(op && (op.timeoutMs || SLOW_OPS[op.id])) || 0));
// Kengaytmasiz UZ operatori vaqtida javob bermasa — oddiy "uzildi" emas, sababi aniq xato
function uzOnly(fn) {
  return async function (op, q) {
    try { return await fn(op, q); }
    catch (error) {
      if (unreachable(op) && error && (error.name === 'AbortError' || /ABORT|TIMEDOUT|ECONN|EHOST|ENETUNREACH/.test(String(error.code || '')))) {
        throw Object.assign(new Error('operator sayti faqat O\'zbekiston tarmog\'idan ochiladi — kengaytma (firma kompyuteri) orqali qidiriladi'),
          { code: 'LIVE_SERVER_UNREACHABLE', phase: error.phase, phaseMs: error.phaseMs });
      }
      throw error;
    }
  };
}
const safeFetch = createSafeFetch({ timeoutMs: Math.max(TIMEOUT, 90000) });

// TezBooking davlat kodlari -> SAMO'dagi ruscha nomlar
// Inglizcha nomlar — zaxira: sahifa inglizcha ochilsa (FlyKhiva sahifasi LANG berilmasa "Tashkent", "TURKEY" deb chiqadi,
// 2026-12-13 sinovi) ruscha nom topilmay operator "jo'nash shahri yo'q" deb bo'sh qaytardi. Sessiya LANG=rus bilan ochiladi,
// bu ro'yxat — sayt tilni baribir o'zgartirmasa.
const COUNTRY_RU = {
  tr: ['Турция', 'Turkey', 'Turkiye', 'Türkiye'], ge: ['Грузия', 'Georgia'], az: ['Азербайджан', 'Azerbaijan'],
  ae: ['ОАЭ', 'Объединенные Арабские Эмираты', 'Объединённые Арабские Эмираты', 'UAE', 'United Arab Emirates'],
  eg: ['Египет', 'Egypt'], my: ['Малайзия', 'Malaysia'], th: ['Таиланд', 'Тайланд', 'Thailand'], vn: ['Вьетнам', 'Vietnam', 'Viet Nam'],
  id: ['Индонезия', 'Бали', 'Indonesia', 'Bali'], lk: ['Шри-Ланка', 'Шри Ланка', 'Sri Lanka'], mv: ['Мальдивы', 'Maldives']
};
// Jo'nash shaharlari (TezBooking kodi -> SAMO'dagi ruscha nomi). Ro'yxat js/data.js dagi FROM bilan bir xil.
const FROM_RU = {
  tas: ['Ташкент', 'Tashkent'], skd: ['Самарканд', 'Samarkand', 'Samarqand'], bhk: ['Бухара', 'Bukhara', 'Buxoro'],
  ugc: ['Ургенч', 'Urgench', 'Urganch'], nma: ['Наманган', 'Namangan'], feg: ['Фергана', 'Fergana', 'Fargona', 'Ferghana'],
  azn: ['Андижан', 'Andijan', 'Andijon'], tmj: ['Термез', 'Termez', 'Termiz'], nvi: ['Навои', 'Navoi', 'Navoiy'],
  ksq: ['Карши', 'Karshi', 'Qarshi'], ncu: ['Нукус', 'Nukus'], dyu: ['Душанбе', 'Dushanbe']
};
// Sahifa va so'rovlar ruscha (SAMO: LANG=rus). Nomlar (shahar, davlat, ovqat, "Нет данных") ruscha bo'yicha o'qiladi.
const LANG_HEADERS = { 'Accept-Language': 'ru-RU,ru;q=0.9' };
const withLang = (url) => (/[?&]LANG=/.test(url) ? url : url + (url.includes('?') ? '&' : '?') + 'LANG=rus');
// GDS (muntazam reys, chipta GDS orqali) paketlar. 2026-11-24 da haqiqiy javoblarda tekshirilgan belgilar:
//   qator klassi "freight-external" (Easybooking), tur nomi "...(GDS)", ma'lumot ustuni "UZ-7255-IST+ GDS/...",
//   Prestige'da "Отели ОАЭ- dynamic (а/к ...)" — dinamik paket ham shu turdagi.
const GDS_RE = /\bGDS\b|регуляр|regular|рег\.\s*рейс|динамич|\bdynamic\b/i;

// SAMO valyuta kodlari (FlyKhiva, Easybooking sahifalaridagi CURRENCY ro'yxatidan, 2026-11-27)
const CURRENCY_CODE = { 2: 'USD', 3: 'EUR', 5: 'UZS' };
const ymd = (iso) => iso.replace(/-/g, '');
const isoFromYmd = (s) => s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
// Reys ustuni (sortie) yo'q qatorda (GDS / muntazam reys) jo'nash kuni: SAMO dagi checkIn — MEHMONXONAGA KIRISH sanasi.
// "6+1" paket (tur 7 tun, mehmonxonada 6) — tunda uchib ertasi kuni kiradi: jo'nash = kirish − 1 kun (Kompas Langkavi
// namunasida: jo'nash 19, kirish 20, 7 tun, mehmonxona 6). 2026-12-22 gacha bunday GDS qatorda jo'nash = kirish deb olinardi:
// FUN&SUN Nyachang GDS "6+1" paketlari (kirish 11-fevral, ya'ni jo'nash 10-fevral) 11-fevral qidiruvida "11 fev" bo'lib chiqardi,
// operator kabinetida esa 11-fevralga Vyetnam paketi yo'q. Kirish = jo'nash bo'lgan (tunlar teng) qatorda jo'nash noma'lum qoladi.
function derivedDep(checkInYmd, nights, hnights) {
  const n = +nights, h = +hnights;
  if (!checkInYmd || !(h > 0) || n - h !== 1) return null;
  const d = new Date(isoFromYmd(String(checkInYmd)) + 'T00:00:00Z');
  if (isNaN(d)) return null;
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();

function isVerificationChallenge(body) {
  return /captchaForm|captcha-wrapper|name=.{0,3}antibot/i.test(String(body || ''));
}
// Operator so'rovni rad etdi: samo.jQuery.notify({type: "error", text: "..."}) — natija qatorlari yo'q.
// Bu "paket yo'q" ("Нет данных") emas: 2026-12-10 jonli sinov — FUN&SUN 14 kunlik oraliqqa "Уменьшите интервал дат до 10"
// deb 0 qator qaytardi va TezBooking buni "paket topilmadi" deb ko'rsatardi (10 kunlik oraliqda 1002 paket bor edi).
function supplierRejection(html) {
  const m = String(html || '').match(/notify\(\{\s*type:\s*["']error["']\s*,\s*text:\s*["']([^"']{0,200})/);
  return m ? m[1].trim() : null;
}
// "Уменьшите интервал дат до 10" -> 10 (operator ruxsat bergan eng uzun kirish oralig'i, kunlarda)
const rangeLimitOf = (text) => { const m = String(text || '').match(/интервал[^0-9]{0,40}(\d{1,2})/i); return m ? +m[1] : 0; };
function rejectedError(text) {
  const max = rangeLimitOf(text);
  return max > 0
    ? Object.assign(new Error('supplier date range limit'), { code: 'LIVE_RANGE_LIMIT', maxDays: max })
    : Object.assign(new Error('supplier rejected the request'), { code: 'LIVE_SUPPLIER_REJECTED' });
}

// SAMO javobi — JavaScript; ichidagi \uXXXX va \/ larni ochish
function unescapeJs(s) {
  return s.replace(/\\u([0-9a-fA-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\\//g, '/').replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\t/g, ' ');
}
const text = (html) => html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&#039;|&#39;/g, "'").replace(/\s+/g, ' ').trim();
function options(js, ctl) {
  const m = js.match(new RegExp('controls\\.' + ctl + '\\)\\.addOptions\\(\\s*\\[([\\s\\S]*?)\\]'));
  if (!m) return [];
  return [...m[1].matchAll(/inc:\s*'(\d+)',\s*title:\s*'([^']*)'(?:,\s*selected:\s*(true|false))?/g)]
    .map(x => ({ inc: x[1], title: unescapeJs(x[2]), sel: x[3] === 'true' }));
}

// Ovqatlanish: SAMO matni -> TezBooking kodi
function mealCode(raw) {
  const s = String(raw || '').toUpperCase();
  if (/UAI|ULTRA/.test(s)) return 'UAI';
  if (/\bAI\b|ALL INC|\bALL\b|\bAL\b|ВСЕ ВКЛ|ВСЁ ВКЛ/.test(s)) return 'AI';
  if (/\bFB\b|FULL BOARD|ПОЛНЫЙ ПАНС|ТР[ЕЁ]ХРАЗ/.test(s)) return 'FB';
  if (/\bHB\b|HALF BOARD|ПОЛУПАНС|ДВУХРАЗ/.test(s)) return 'HB';
  if (/\bBB\b|BREAKFAST|\bABF\b|ЗАВТРАК/.test(s)) return 'BB';
  return 'RO';
}
// Mehmonxonada joy: Y — bor, R — so'rov bo'yicha, F/N/S — yo'q, L — kam
function availOf(cls) {
  const m = [...cls.matchAll(/hotel_availability_([A-Z])/g)].map(x => x[1]);
  if (!m.length) return 'req';
  if (m.includes('Y')) return 'ok';
  if (m.includes('L')) return 'few';
  if (m.includes('R')) return 'req';
  return 'stop';
}
// Reysdagi joy (borish va qaytish). Operatorning o'z yozuvi (title) birinchi: "есть места" / "мало мест" / "нет мест".
// Harf kodi faqat yozuv bo'lmasa: Y — bor, N — yo'q, F — kam ("мало мест", 2026-11-26 da Kazunion, FS Travel'da tekshirilgan),
// boshqa harf (R — so'rov bo'yicha, L) — kam deb olinadi. Oldin F "yo'q" deb o'qilib, kam joyli turlar chiqarib tashlanardi.
function seatState(code, title) {
  const t = String(title || '').toLowerCase();
  if (/нет мест|no seats|joy yo/.test(t)) return 'none';
  if (/мало|few|kam/.test(t)) return 'few';
  if (/есть|available|bor/.test(t)) return 'ok';
  if (code === 'Y') return 'ok';
  if (code === 'N') return 'none';
  return 'few';
}
function seatsOf(html) {
  const m = [...html.matchAll(/<[^>]*\bfr_place_[rl]\s+([A-Z])\b[^>]*>/g)].map(x => seatState(x[1], (x[0].match(/title="([^"]*)"/) || [])[1]));
  if (!m.length) return 'ok';
  if (m.some(s => s === 'none')) return 'none';
  if (m.some(s => s === 'few')) return 'few';
  return 'ok';
}

// ---------- So'rovlar (har bir operator uchun cookie sessiyasi) ----------
const sessions = new Map();          // opId|page -> { base, cookie, at }
const metaCache = new Map();         // opId|shahar -> { states, at }  (davlatlar ro'yxati, 6 soat)

// Operatorga soatlik so'rov limiti (server/live/budget.js): limit tugasa — so'rov yuborilmaydi (LIVE_BUDGET → "throttled")
let budget = null;
function setBudget(b) { budget = b || null; }
const pageCount = (id, max) => (budget && budget.pagesFor ? budget.pagesFor(id, max) : max);
// Chala sahifa (ro'yxat bo'sh): "sotmaydi" / "uchmaydi" degani emas — xato deb olinadi va keshga yozilmaydi.
// (2026-12-03: Centrum sahifasi chala kelib, 1 soat "Toshkentdan uchmaydi" bo'lib turardi.)
const incomplete = () => Object.assign(new Error('supplier page incomplete'), { code: 'LIVE_UPSTREAM_STATUS' });
const budgetError = () => Object.assign(new Error('operator request budget exhausted'), { code: 'LIVE_BUDGET' });

async function http(op, url, opts, signal, fetchImpl = safeFetch) {
  const allowedOrigin = new URL(op.search).origin;
  // op.transport — agentlik brauzeri (kengaytma) orqali olish: so'rov agentlikning o'z login qilingan sessiyasida (o'z cookie,
  // o'z IP) bajariladi. Cookie'ni brauzer o'zi qo'shadi, shuning uchun server budjeti (umumiy IP limiti) bu yo'lga qo'llanmaydi.
  const transport = (op && op.transport) || fetchImpl;
  if (budget && !(op && op.transport)) {
    if (!budget.take(op.id)) throw budgetError();
    await budget.pace(op.id);                       // so'rovlar orasida kamida 1,5 s (LIVE_OP_MIN_GAP_MS)
  }
  const r = await transport(url, Object.assign({ signal, allowedOrigin }, opts));
  if (!r.ok) {
    const error = new Error('supplier request failed');
    error.code = 'LIVE_UPSTREAM_STATUS';
    error.status = r.status;
    throw error;
  }
  return r;
}

// ---------- Agentlik kabinetiga kirish (SAMO "logon" formasi) ----------
const LOGIN_FORM = /id="loginForm"/;

// Bitta kirish: kabinet sahifasi (cookie + logon_key) -> forma POST -> kabinetni qayta ochib tekshirish.
// Natija — kabinet sessiyasi cookie'si. Parol faqat operatorning o'z saytiga, forma tanasida yuboriladi.
async function logon(op, creds, signal, fetchImpl = safeFetch) {
  const origin = new URL(op.search).origin;
  const url = origin + '/cl_refer';
  const headers = { 'User-Agent': UA, Accept: 'text/html' };
  let r = await http(op, url, { headers }, signal, fetchImpl);
  let cookie = mergeCookies('', setCookiesOf(r));
  const page = await r.text();
  if (!LOGIN_FORM.test(page)) throw authError('LIVE_AUTH_NO_FORM');
  const key = (page.match(/name="logon_key"[^>]*value="([^"]*)"/) || [])[1] || '';
  const body = new URLSearchParams({
    logon_type: 'agency', samo_action: 'logon', logon_key: key, login: creds.login, password: creds.password
  }).toString();
  r = await fetchImpl(url, {
    method: 'POST', body, redirect: 'manual', signal, allowedOrigin: origin,
    headers: Object.assign({}, headers, { 'Content-Type': 'application/x-www-form-urlencoded', Origin: origin, Referer: url, Cookie: cookie })
  });
  if (r.status >= 400) throw Object.assign(new Error('supplier request failed'), { code: 'LIVE_UPSTREAM_STATUS', status: r.status });
  cookie = mergeCookies(cookie, setCookiesOf(r));
  // Kirgan bo'lsak kabinetda login formasi qolmaydi
  r = await http(op, url, { headers: Object.assign({}, headers, { Cookie: cookie }) }, signal, fetchImpl);
  cookie = mergeCookies(cookie, setCookiesOf(r));
  if (LOGIN_FORM.test(await r.text())) throw authError('LIVE_AUTH_FAILED');
  return cookie;
}

// Kabinet sessiyalari (server/live/auth.js): 20 daqiqa, noto'g'ri parol — 30 daqiqa qayta urinilmaydi
const auth = createAuth({ logon });
// Operatorning kabinet cookie'si ('' — login yo'q yoki kirib bo'lmadi: qidiruv ochiq sahifa orqali)
const authCookie = (op, signal, opts) => auth.session(op, signal, opts);
// Kirish holati (parolsiz): none — login berilmagan, pending — hali kirilmagan, authenticated | failed
const authStatus = (id, env) => auth.status(id, env);
// Login almashtirilganda (yoki testlarda) kabinet sessiyasini unutish
// id: operator ('prestige'), firma kabineti ('a:<firma>:<operator>') yoki butun firma ('a:<firma>:')
function resetAuth(id) {
  auth.reset(id);
  if (!id) { sessions.clear(); return; }
  const prefix = id.endsWith(':') ? id : id + '|';
  [...sessions.keys()].filter(k => k.startsWith(prefix)).forEach(k => sessions.delete(k));
}
// page: search_tour (turlar) | search_hotel (faqat mehmonxona) | tickets (aviachiptalar)
const pageUrl = (op, page) => (page === 'search_tour' ? op.search : op.search.replace(/[^/]*$/, page));
const selectOptions = (html, name) => {
  const sel = html.match(new RegExp('<select[^>]*name="' + name + '"[^>]*>([\\s\\S]*?)</select>', 'i'));
  return sel ? [...sel[1].matchAll(/<option[^>]*value="([\d.]+)"[^>]*>([^<]+)/g)].map(x => ({ inc: x[1], title: x[2].trim() })) : [];
};
async function session(op, signal, page) {
  page = page || 'search_tour';
  // Firma kabineti bilan ochilgan sahifa sessiyasi (cookie) faqat o'sha firmaniki
  const sk = (op.authKey || op.id) + '|' + page;
  const s = sessions.get(sk);
  if (s && Date.now() - s.at < 20 * 60000) return s;
  // op.transport — agentlik brauzeri: sessiyaga brauzer o'zi login qilgan, server kabinetga kirmaydi (cookie brauzerda)
  const loggedIn = op.transport ? '' : await authCookie(op, signal);       // '' — loginsiz (ochiq sahifa / brauzer sessiyasi)
  const headers = Object.assign({ 'User-Agent': UA, Accept: 'text/html' }, LANG_HEADERS);
  if (loggedIn) headers.Cookie = loggedIn;
  const r = await http(op, withLang(pageUrl(op, page)), { headers }, signal);
  const cookie = mergeCookies(loggedIn, setCookiesOf(r));
  const html = await r.text();
  if (isVerificationChallenge(html)) {
    if (budget) budget.onCaptcha(op.id);
    throw Object.assign(new Error('Supplier requires human verification'), { code: 'LIVE_VERIFICATION_REQUIRED' });
  }
  // Jo'nash shaharlari va davlatlar sahifaning o'zida: <select name="TOWNFROMINC"> <option value="1853">Ташкент</option>
  // loginWall — sahifa qidiruv o'rniga kirish formasini berdi (Centrum: ochiq sahifada shaharlar yo'q, faqat login bilan)
  const ns = { base: r.url.split('?')[0], cookie, towns: selectOptions(html, 'TOWNFROMINC'), states: selectOptions(html, 'STATEINC'),
    loginWall: LOGIN_FORM.test(html) && !/name="TOWNFROMINC"/.test(html), at: Date.now() };
  sessions.set(sk, ns);
  return ns;
}
async function samo(op, qs, signal, page) {
  const s = await session(op, signal, page);
  const r = await http(op, s.base + '?' + qs, { headers: Object.assign({ 'User-Agent': UA, 'X-Requested-With': 'XMLHttpRequest', Referer: s.base, Cookie: s.cookie }, LANG_HEADERS) }, signal);
  const body = await r.text();
  if (isVerificationChallenge(body)) {
    if (budget) budget.onCaptcha(op.id);
    throw Object.assign(new Error('Supplier requires human verification'), { code: 'LIVE_VERIFICATION_REQUIRED' });
  }
  return body;
}

// Tanlangan shahardan qaysi davlatlarga tur bor (6 soat keshda)
async function states(op, townInc, signal) {
  const k = op.id + '|' + townInc, c = metaCache.get(k);
  if (c && Date.now() - c.at < 6 * 3600000) return c.states;
  const st = options(await samo(op, 'samo_action=TOWNFROMINC&TOWNFROMINC=' + townInc, signal), 'STATEINC');
  if (!st.length) throw incomplete();
  metaCache.set(k, { states: st, at: Date.now() });
  return st;
}
// Davlatdagi mehmonxonalar ro'yxati (davlat tanlanganda sahifa oladigan "samo.hotelDynamic = [{"id":..,"name":..}]"), 6 soat keshda
// Shu so'rovning o'zida kurort shaharlar ham keladi (TOWNS): guruh (shahar, masalan "Стамбул", "Дубай") va uning ichidagi
// tumanlar kodlari (<label class="groupname">Дубай</label> ... <input type="checkbox" value="1354"/> Шарджа). 2026-11-27 sinovi:
// Easybooking BAA, TOWNS=1354 (Шарджа) -> 80 qatorning hammasi Шарджа; filtrsiz — Dubay, Abu-Dabi, Ajman aralash.
function parseTowns(html) {
  const at = html.indexOf('controls.TOWNS');
  if (at < 0) return [];
  const next = html.indexOf('controls.', at + 20);
  const block = html.slice(at, next > 0 ? next : undefined);
  const groups = [];
  const re = /<label class="groupname">[\s\S]*?\/>([^<]*)<\/label>|<input type="checkbox"\s+value="(\d+)"\s*\/>\s*([^<]*)<\/label>/g;
  let m, cur = null;
  while ((m = re.exec(block))) {
    if (m[1] !== undefined) { cur = { name: m[1].trim(), subs: [] }; groups.push(cur); continue; }
    const sub = { key: m[2], name: m[3].trim() };
    if (!cur) groups.push({ name: sub.name, subs: [sub] }); else cur.subs.push(sub);
  }
  return groups;
}
// Bir xil so'rov ikki marta yuborilmaydi (ketayotgani kutiladi). Javob katta bo'lishi mumkin (Kompas BAA: 2,4 MB, 34 s) —
// o'z vaqt chegarasi bilan, qidiruv bekor qilinsa ham fonda tugab keshga tushadi.
const metaPending = new Map();
async function stateMeta(op, townInc, stateInc, signal) {
  const k = op.id + '|' + townInc + '|' + stateInc + '|meta', c = metaCache.get(k);
  if (c && Date.now() - c.at < 6 * 3600000) return c;
  if (!metaPending.has(k)) {
    const p = (async () => {
      const js = await samo(op, 'samo_action=STATEINC&TOWNFROMINC=' + townInc + '&STATEINC=' + stateInc, AbortSignal.timeout(90000));
      const hotels = [];
      for (const m of js.matchAll(/\{"id":(\d+),"name":"((?:[^"\\]|\\.)*)"/g)) {
        try { hotels.push({ id: m[1], name: JSON.parse('"' + m[2] + '"') }); } catch (e) { /* buzilgan nom — o'tkazib yuboriladi */ }
      }
      const meta = { hotels, towns: parseTowns(unescapeJs(js)), at: Date.now() };
      metaCache.set(k, meta);
      return meta;
    })().finally(() => metaPending.delete(k));
    p.catch(() => {});
    metaPending.set(k, p);
  }
  const pending = metaPending.get(k);
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    pending.then(resolve, reject);
  });
}
// Shaharlar ro'yxati shuncha vaqtda kelmasa — qidiruv kutmaydi (natija shahar nomi bo'yicha saralanadi), ro'yxat fonda keshga tushadi
const META_WAIT_MS = 12000;
const within = (promise, ms) => Promise.race([promise, new Promise(resolve => setTimeout(() => resolve(null), ms).unref())]);
const hotelsOf = async (op, townInc, stateInc, signal) => (await stateMeta(op, townInc, stateInc, signal)).hotels;
// Tanlangan shahar -> operatorning TOWNS kodlari: guruh nomi mos kelsa — butun guruh, aks holda mos tumanlar
function townKeys(towns, match) {
  const keys = [];
  towns.forEach(g => {
    if (match(g.name)) g.subs.forEach(s => keys.push(s.key));
    else g.subs.forEach(s => { if (match(s.name)) keys.push(s.key); });
  });
  return [...new Set(keys)];
}
async function departure(op, from, signal) {
  const s = await session(op, signal);
  if (!s.towns.length) {
    sessions.delete((op.authKey || op.id) + '|search_tour');
    // Qidiruv faqat agentlik kabineti orqali (login yo'q yoki kirib bo'lmadi): "login kerak", "javob bermadi" emas
    if (s.loginWall) throw authError('LIVE_AUTH_REQUIRED');
    throw incomplete();
  }
  const want = (FROM_RU[from] || FROM_RU.tas).map(norm);
  return s.towns.find(t => want.includes(norm(t.title)));
}
const shiftIso = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const tomorrowIso = () => shiftIso(new Date().toISOString().slice(0, 10), 1);

// ---------- Natija qatorlarini o'qish ----------
function parseRows(op, js) {
  const html = unescapeJs(js);
  const out = [];
  const rowRe = /<tr\s+class="([^"]*\bprice_info\b[^"]*)"([^>]*)>([\s\S]*?)<\/tr>/g;
  let m;
  while ((m = rowRe.exec(html))) {
    const cls = m[1], attrs = m[2], body = m[3];
    const attr = (n) => (attrs.match(new RegExp('data-' + n + '="([^"]*)"')) || [])[1] || '';
    const key = (n) => (cls.match(new RegExp('\\b' + n + '-(\\d+)')) || [])[1] || '';
    const tds = [...body.matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/g)].map(x => ({ cls: x[1], html: x[2] }));
    const hotelTd = tds.find(t => /link-hotel/.test(t.cls));
    // Narx USD da (so'rovda CURRENCY=2). Operator narxi boshqa valyutada bo'lsa (Kompas, FlyKhiva Turkiyani EUR da beradi) —
    // operatorning o'zi so'ralgan valyutaga o'girgan narxi (data-converted-price-number; 2026-11-27: 987.19 EUR → 1083 USD).
    // Oldin bunday qatorlar tashlab yuborilardi va shu operatorlarning butun Turkiyasi ko'rinmasdi.
    const cat = body.match(/data-cat-price="([\d.]+)"[\s\S]*?data-cat-currency="(\d+)"/);
    const conv = body.match(/data-converted-price-number="([\d.]+)"/);
    if (!hotelTd) continue;
    // Narx — operator qaytargan jami summa aynan (kasri bilan): data-cat-price. USD bo'lmasa (EUR) — saralash va mijoz narxi uchun
    // operatorning o'zi o'girgan USD (data-converted-price-number), asl summa va valyuta opPrice/opCurrency da saqlanadi.
    // (2026-12-08: bir kun ekrandagi yaxlit raqam olingan edi — 2491.7 o'rniga 2492; endi yana aynan summa.)
    // Narx umuman bo'lmasa — qator tashlanmaydi: price null ("Narx mavjud emas"), boshqa paket narxi qo'yilmaydi.
    const priceM = cat && cat[2] === '2' ? cat : conv;
    // "Consul Hotel *** (Баку)", "Rixos 5* (Antalya)", "SAN MARINO HOTEL ** (Dubai (Deira))" — oxirgi qavs (ichma-ich ham) shahar
    let rest = text(hotelTd.html), city = '';
    if (rest.endsWith(')')) {
      for (let i = rest.length - 1, d = 0; i >= 0; i--) {
        if (rest[i] === ')') d++;
        else if (rest[i] === '(' && --d === 0) { city = rest.slice(i + 1, -1).trim(); rest = rest.slice(0, i).trim(); break; }
      }
    }
    const sm = rest.match(/\s*(\*{1,5}|\d\s*\*)\s*$/);
    const stars = sm ? (/\d/.test(sm[1]) ? +sm[1].match(/\d/)[0] : sm[1].length) : 0;
    const name = (sm ? rest.slice(0, sm.index) : rest).trim();
    const plain = tds.map(t => text(t.html));
    const idx = tds.indexOf(hotelTd);
    const mealRaw = plain[idx + 2] || '';
    const room = plain[idx + 3] || '';
    const tourTd = tds.find(t => /\btour\b/.test(t.cls));
    const tour = tourTd ? text(tourTd.html) : '';
    // Uchish: <td class="arrival sortie ..."> 06.12.2026 <span data-popup="вылеты">10:25</span> — charter paketlarda bor
    const sortie = tds.find(t => /\bsortie\b/.test(t.cls));
    const depM = sortie && text(sortie.html).match(/(\d{2})\.(\d{2})\.(\d{4})\s+(\d{1,2}):(\d{2})/);
    // Ma'lumot ustuni: "TAS-2-SSH" (qayerdan-…-qayerga) yoki "UZ-7255-IST+ GDS/…"
    const infoTd = tds.find(t => /\btype_price\b/.test(t.cls));
    const info = infoTd ? text(infoTd.html) : '';
    const route = info.match(/\b([A-Z]{3})-\d+-([A-Z]{3})\b/);
    out.push({
      opId: op.id, hotelKey: attr('hotel') || key('hotelKey'), hotel: name, stars: Math.min(5, stars), city,
      tour, gds: /\bfreight-external\b/.test(cls) || GDS_RE.test(tour) || /\bGDS\b/.test(info),
      dep: depM ? +depM[4] * 60 + +depM[5] : null, depDate: depM ? depM[3] + '-' + depM[2] + '-' + depM[1] : derivedDep(attr('checkin') || key('checkIn'), attr('nights') || key('nights'), attr('hnights') || key('hnights')),
      ...(!depM && derivedDep(attr('checkin') || key('checkIn'), attr('nights') || key('nights'), attr('hnights') || key('hnights')) ? { depDerived: true } : {}),
      fromCode: route ? route[1] : '', toCode: route ? route[2] : '', checkIn: isoFromYmd(attr('checkin') || key('checkIn')), nights: +(attr('nights') || key('nights')),
      // Mehmonxonadagi tunlar (SAMO hnights): "6+1" paketda nights 7, hnights 6 — 7 kechalik paket bilan aralashmasin
      hotelNights: +(attr('hnights') || key('hnights')) || null,
      // Operatorning tarif (SPO) va tur dasturi ID'lari, yo'lovchi tarkibi — paketni ajratish uchun
      // (2026-12-08 da FlyKhiva qatorida ko'rilgan: "tourKey-231 spoKey-175433 ... adult-2 child-0"). Alohida taklif ID'si SAMO'da yo'q.
      tariff: key('spoKey'), tourKey: key('tourKey'), pax: key('adult') ? key('adult') + '+' + (key('child') || '0') : '',
      meal: mealCode(mealRaw), mealRaw, room, roomKey: key('roomKey'), mealKey: key('mealKey'),
      price: priceM ? cents(parseFloat(priceM[1])) : null, avail: availOf(body), seats: seatsOf(body),
      ...(priceM && cat && cat[2] !== '2' ? { opPrice: cents(parseFloat(cat[1])), opCurrency: CURRENCY_CODE[cat[2]] || cat[2] } : {})
    });
  }
  return out;
}

// ---------- Qidiruv ----------
// Operator natijasi sahifalab keladi (80–100 qator, FS Travel 1000), narx bo'yicha arzonidan qimmatiga (2026-11-27 da tekshirilgan).
// Har qo'shimcha sahifa — operatorga yana bitta so'rov, demak CAPTCHA xavfi ortadi (2026-12-12). Shuning uchun birinchi
// qidiruvda faqat ochilgan sahifa (eng arzon ~100 paket, narx bo'yicha saralangan) olinadi: LIVE_MAX_PAGES=1. Qolgan
// sahifalar — faqat agent "Operatordan yana yuklash" bosganda (q.page: shu sahifadan boshlab LIVE_MORE_PAGES sahifa).
// Ko'proq kerak bo'lsa .env da LIVE_MAX_PAGES oshiriladi.
const MAX_PAGES = Math.max(1, Math.min(20, Number(process.env.LIVE_MAX_PAGES) || 1));
const MORE_PAGES = Math.max(1, Math.min(20, Number(process.env.LIVE_MORE_PAGES) || 6));
// Tungi reys oqimi (kirish = tanlangan kun + 1): bu operatorga IKKINCHI so'rov. 2026-12-12: sukut bo'yicha o'chiq — har
// operatorga faqat BITTA so'rov (ochilgan sahifa), CAPTCHA kamroq. Jonli sinovda Kompas/FUN&SUN reys sanasi = kirish sanasi
// (kunduzgi), shuning uchun bu oqim deyarli kerak bo'lmagan. Tungi reysli yo'nalish uchun kerak bo'lsa: LIVE_NIGHT_STREAM=1.
const NIGHT_STREAM = process.env.LIVE_NIGHT_STREAM === '1';
const PAGE_BATCH = 3;                 // bitta operatorga bir vaqtda ko'pi bilan shuncha sahifa so'rovi
const BIG_PAGE = 500;                 // sahifasi shundan katta bo'lsa (FS Travel) — bir martada bitta sahifa
const cents = (n) => Math.round(n * 100) / 100;
const rowKey = (r) => [r.hotelKey, r.checkIn, r.nights, r.hotelNights, r.roomKey, r.mealKey, r.tour, r.tourKey, r.tariff, r.pax, r.depDate, r.dep, r.price].join('|');
// Sahifalagich: <span class="page" data-page="13"> — joriy sahifadan keyingisi bormi
const hasNextPage = (html, page) => [...html.matchAll(/data-page="(\d+)"/g)].some(m => +m[1] > page);
const PAGE_SIZE = new Map();
const countRows = (html) => (html.match(/<tr\s+class="[^"]*\bprice_info\b/g) || []).length;

// start..(start+count-1) sahifalar; { rows, more, next }: more — operatorda yana sahifa bor, next — undan keyingi so'raladigan sahifa
// onFirst — birinchi sahifa kelgach chaqiriladi (qo'shni kunlar so'rovi shundan keyin boshlanadi)
// samoPage — operator sahifasi: search_tour (sukut) yoki search_hotel (faqat mehmonxona)
// gate — 2-sahifadan boshlab keyingi sahifalar shu va'da bajarilguncha kutadi (ko'pi bilan deadline gacha): avval qo'shni
// kunlarning eng arzonlari olinadi, keyin tanlangan kunning qimmatroq sahifalari.
// opts: { keep(pageRows) — false bo'lsa keyingi sahifalar so'ralmaydi (sahifada tanlangan kunga jo'naydigan paket deyarli yo'q) }
async function pages(op, qs, start, count, signal, deadline, onFirst, samoPage, gate, opts) {
  // onFirst har qanday chiqishda chaqiriladi (xato, "временно недоступен") — kutib turgan so'rov osilib qolmasin
  try { return await pagesLoop(op, qs, start, count, signal, deadline, () => { if (onFirst) { const f = onFirst; onFirst = null; f(); } }, samoPage, gate, opts || {}); }
  finally { if (onFirst) onFirst(); }
}
// Va'dani kutish, lekin deadline dan oshmay (signal bekor qilinsa — darhol)
function waitGate(gate, deadline, signal) {
  return new Promise(resolve => {
    const ms = Math.max(0, deadline - Date.now());
    const tm = setTimeout(resolve, ms);
    const done = () => { clearTimeout(tm); if (signal) signal.removeEventListener('abort', done); resolve(); };
    if (signal) { if (signal.aborted) return done(); signal.addEventListener('abort', done, { once: true }); }
    Promise.resolve(gate).then(done, done);
  });
}
async function pagesLoop(op, qs, start, count, signal, deadline, onFirst, samoPage, gate, opts = {}) {
  const rows = [], seen = new Set();
  let useless = false;          // opts.keep: oxirgi sahifa foydasiz edi — keyingi to'plam so'ralmaydi
  // Birinchi sahifa doim yolg'iz so'raladi: sekin operatorda (Kompas BAA ~15 s/sahifa) 3 ta sahifa birdan so'ralsa,
  // birinchisi ham sekinlashib vaqt chegarasidan oshardi va butun qidiruv bekor bo'lardi. Keyingilari — PAGE_BATCH tadan
  // (sahifasi katta bo'lsa — FS Travel 1000 qator — bittadan).
  // stop — keyingi sahifalar nega olinmay qoldi (jurnal va owner panel uchun): verification_required (operator CAPTCHA
  // so'radi — 2026-12-10, Easybooking serverda 2 sahifadan keyin), timeout, error, empty_page, deadline
  let next = start, more = true, batch = 1, incomplete = false, fetched = 0, read = 0, parsed = 0, stop = null;
  // Bosqich vaqtlari (ms): 1-sahifa javobi (operator), hamma sahifalar, qatorlarni o'qish (tahlil)
  const t0 = Date.now(), timing = { firstPageMs: null, pagesMs: 0, parseMs: 0 };
  const after = () => { const n = PAGE_SIZE.get(op.id); return n != null && n > BIG_PAGE ? 1 : PAGE_BATCH; };
  while (more && next < start + count) {
    if (next > start && gate) { await waitGate(gate, deadline, signal); gate = null; }
    if (next > start && Date.now() > deadline) { incomplete = true; stop = 'deadline'; break; }   // vaqt tugadi — bor natija qoladi, "yana yuklash" mumkin
    const list = [];
    for (let i = 0; i < batch && next + i < start + count; i++) list.push(next + i);
    const got = await Promise.all(list.map(p => {
      const s = new URLSearchParams(qs); s.set('PRICEPAGE', String(p));
      return samo(op, s.toString(), signal, samoPage).then(js => ({ p, html: unescapeJs(js), js }))
        .catch(error => { if (p === start) throw error; return { p, error }; });
    }));
    if (timing.firstPageMs == null) timing.firstPageMs = Date.now() - t0;
    let halted = false;
    for (const g of got) {
      if (g.error) { more = true; halted = true; stop = pageStop(g.error); break; }   // sahifa kelmadi — keyingi safar shundan boshlab
      fetched++;
      if (g.p === start && /временно недоступен/.test(g.html)) return { rows, more: false, next, closed: true, pages: fetched, read };
      const n = countRows(g.html);
      // Operator so'rovni rad etdi (xato xabari, qator yo'q): birinchi sahifada — xato ("paket yo'q" emas), keyingisida — qisman
      const rejected = !n && supplierRejection(g.html);
      if (rejected && g.p === start) throw rejectedError(rejected);
      read += n;
      // Oldingi sahifa "keyingisi bor" degan, bu esa bo'sh — operator xatosi/yuklama (oxirgi sahifa bo'sh kelmaydi):
      // shu sahifadan qayta so'rash mumkin bo'lib qoladi ("yana yuklash")
      if (!n && g.p > start) { more = true; halted = true; stop = 'empty_page'; break; }
      next = g.p + 1;
      const tp = Date.now();
      const all = parseRows(op, g.js);
      timing.parseMs += Date.now() - tp;
      parsed += all.length;
      const fresh = all.filter(r => !seen.has(rowKey(r)));
      fresh.forEach(r => { seen.add(rowKey(r)); rows.push(r); });
      // FS Travel sahifalagich chiqarmaydi (1000 qatorli sahifa, keyingisi PRICEPAGE bilan; 2026-11-27: BAA 5 sahifa, 4997 paket):
      // sahifalagich yo'q va sahifa to'la bo'lsa — davomi bor deb olinadi (bo'sh keyingi sahifa "yo'q" deb tugatadi)
      more = n > 0 && (/class="pager"/.test(g.html) ? hasNextPage(g.html, g.p) : n >= BIG_PAGE);
      if (more) PAGE_SIZE.set(op.id, Math.max(n, PAGE_SIZE.get(op.id) || 0));
      // Sahifada tanlangan kunga jo'naydigan paket deyarli yo'q (narx bo'yicha saralangan — keyingilarida ham) — to'plamdagi
      // qolgan (allaqachon kelgan) sahifalar o'qiladi, keyingi to'plam so'ralmaydi
      if (opts.keep && !opts.keep(all)) useless = true;
      if (!more) break;
    }
    onFirst();
    batch = after();
    if (halted) { incomplete = true; break; }
    if (useless) break;
  }
  // incomplete — rejadagi sahifalar xato/vaqt tufayli olinmay qoldi (ataylab cheklangan sahifalar emas): bunday natija bazada
  // qisqa muddat "yangi" hisoblanadi (server/live/index.js). useless — ataylab to'xtatildi (keep), operatorda davomi bo'lishi mumkin
  timing.pagesMs = Date.now() - t0;
  return { rows, more, next, incomplete, pages: fetched, read, parsed, useless, stop, timing };
}
// Keyingi sahifa xatosi -> sabab (qiymatsiz kod; xabar matni logga chiqmaydi)
function pageStop(error) {
  const code = error && error.code;
  if (code === 'LIVE_VERIFICATION_REQUIRED') return 'verification_required';
  if (code === 'LIVE_BUDGET') return 'throttled';
  if ((error && error.name === 'AbortError') || code === 'ETIMEDOUT') return 'timeout';
  return 'error';
}

// Kirish oralig'i [from..till] operatorning ruxsat etilgan oralig'idan (LIVE_RANGE_LIMIT) uzun bo'lsa — bo'laklarga bo'lib.
// Har bo'lak o'sha sahifa raqamlari bilan (page..page+count-1): "yana yuklash" (page = next) hamma bo'laklarda davom etadi.
// Bo'laklar ketma-ket (operatorga parallel yuklama oshmasin), sahifa soni bo'laklarga bo'linadi.
const RANGE_MAX = new Map();          // opId -> operator aytgan eng uzun oraliq (kun)
const daysIncl = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;
function splitRange(from, till, max) {
  if (!max || daysIncl(from, till) <= max) return [[from, till]];
  const out = [];
  for (let a = from; a <= till;) {
    const b = shiftIso(a, max - 1) < till ? shiftIso(a, max - 1) : till;
    out.push([a, b]);
    a = shiftIso(b, 1);
  }
  return out;
}
async function rangePages(op, qsFor, from, till, page, count, signal, deadline, retried = false) {
  const chunks = splitRange(from, till, RANGE_MAX.get(op.id));
  if (chunks.length === 1) {
    try { return await pages(op, qsFor(from, till), page, count, signal, deadline); }
    catch (error) {
      if (error.code !== 'LIVE_RANGE_LIMIT' || retried || !(error.maxDays < daysIncl(from, till))) throw error;
      RANGE_MAX.set(op.id, error.maxDays);
      return rangePages(op, qsFor, from, till, page, count, signal, deadline, true);
    }
  }
  const per = Math.max(1, Math.ceil(count / chunks.length));
  const out = { rows: [], more: false, next: page, incomplete: false, pages: 0, read: 0, parsed: 0, chunks: chunks.length };
  let closed = 0;
  for (const [a, b] of chunks) {
    if (out.pages && Date.now() > deadline) { out.incomplete = true; out.stop = out.stop || 'deadline'; break; }
    let r;
    try { r = await pages(op, qsFor(a, b), page, per, signal, deadline); }
    catch (error) { if (!out.pages) throw error; out.incomplete = true; out.stop = out.stop || pageStop(error); break; }
    out.pages += r.pages || 0; out.read += r.read || 0; out.parsed += r.parsed || 0;
    if (r.closed) { closed++; continue; }
    out.rows.push(...r.rows);
    out.more = out.more || !!r.more;
    out.next = Math.max(out.next, r.next || page);
    out.incomplete = out.incomplete || !!r.incomplete;
    out.stop = out.stop || r.stop || null;
    if (r.stop === 'verification_required') break;     // CAPTCHA — qolgan bo'laklar so'ralmaydi
  }
  if (closed === chunks.length) out.closed = true;
  return out;
}

// Qo'shni kunlar oralig'i [from..till]: har so'rovda 1-sahifa. Sahifa to'la (operatorda davomi bor) va oraliq oxiriga
// yetilmagan bo'lsa — kelgan oxirgi kundan keyingi kundan boshlab yana so'raladi. Natija: oraliqdagi har bir kunning eng
// arzon paketlari (operator sana bo'yicha tartiblasa ham, narx bo'yicha tartiblasa ham).
const WINDOW_STEPS = 2;
const nextIso = (iso) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
// onFirstStep — birinchi so'rov tugagach (natija yoki xato) chaqiriladi. Keyingi qadamda xato bo'lsa (vaqt tugadi, CAPTCHA,
// limit) oldingi qadamlarda olingan qatorlar saqlanadi (2026-12-06: bitta xato butun oraliqni bo'sh qilib, Kompas va
// Easybooking'da qo'shni kunlar umuman chiqmay qolardi).
async function aroundRange(op, qsFor, from, till, steps, signal, deadline, samoPage, onFirstStep) {
  const rows = [];
  const stat = { pages: 0, read: 0, parsed: 0 };
  let first = onFirstStep;
  const firstDone = () => { if (first) { const f = first; first = null; f(); } };
  try {
    for (let step = 0; step < steps && from <= till; step++) {
      if (step > 0 && Date.now() > deadline) break;
      let res;
      try { res = await pages(op, qsFor(from, till), 1, 1, signal, deadline, null, samoPage); }
      catch (error) { if (!rows.length) throw error; break; }
      finally { firstDone(); }
      stat.pages += res.pages || 0; stat.read += res.read || 0; stat.parsed += res.parsed || 0;
      const inRange = res.rows.filter(r => r.checkIn >= from && r.checkIn <= till);
      rows.push(...inRange);
      if (!res.more || !inRange.length) break;                // hammasi bitta sahifaga sig'di (yoki operator boshqa kunlarni berdi)
      const last = inRange.reduce((m, r) => (r.checkIn > m ? r.checkIn : m), '');
      if (last >= till) break;
      from = nextIso(last);
    }
  } finally { firstDone(); }
  return { rows, pages: stat.pages, read: stat.read, parsed: stat.parsed };
}

// Operator qatoridagi yo'lovchi tarkibi ("2+1", SAMO adult/child kalitlari) so'rovga mos keladimi. Ba'zi operatorlar CHILD
// parametrini e'tiborsiz qoldirib, kattalar narxini yoki boshqa tarkib narxini qaytaradi — bunday paket boshqa paket.
// Chaqaloq (2 yoshgacha) ba'zi operatorlarda bola deb sanalmaydi, shuning uchun bola soni chaqaloqlar soniga qadar kam bo'lishi mumkin.
// Tarkib yozilmagan qator (pax bo'sh) qoldiriladi.
function paxMatches(pax, adults, childAges) {
  if (!pax) return true;
  const m = String(pax).match(/^(\d+)\+(\d+)$/);
  if (!m) return true;
  const ages = (childAges || []).map(Number);
  const infants = ages.filter(a => a < 2).length;
  const a = +m[1], c = +m[2];
  return a === Number(adults) && c <= ages.length && c >= ages.length - infants;
}

// Paket qaysi bosqichda va nega tushdi: operator qaytargan (read) -> o'qilgan -> takror (dup) -> sana / tunlar / mehmonxona /
// shahar filtri -> qolgan (kept). Faqat sonlar (mijoz ma'lumoti yo'q).
function funnel(st, rows, checks) {
  const pagesN = st.pages || 0, read = st.read || 0, parsed = st.parsed || 0;
  // unreadable — operator qatori bor, lekin o'qib bo'lmadi (mehmonxona ustuni yo'q); dup — aynan bir xil taklif takrori
  const drop = { unreadable: Math.max(0, read - parsed), dup: Math.max(0, parsed - rows.length), date: 0, nights: 0, pax: 0, hotel: 0, city: 0 };
  // paxDropped — tarkib tekshiruvida tushgan qatorlarning operator yozgan tarkibi ("2+0": 7): bolali so'rovga operator
  // kattalar narxini qaytardimi yoki boshqa joylashuvnimi — tekshirish skriptida ko'rinadi
  const paxDropped = {};
  const kept = rows.filter(o => {
    for (const [k, ok] of checks) if (!ok(o)) {
      drop[k]++;
      if (k === 'pax') { const v = o.pax || '?'; paxDropped[v] = (paxDropped[v] || 0) + 1; }
      return false;
    }
    return true;
  });
  Object.keys(drop).forEach(k => { if (!drop[k]) delete drop[k]; });
  const stats = { pages: pagesN, read, parsed, kept: kept.length, drop };
  if (Object.keys(paxDropped).length) stats.paxDropped = paxDropped;
  return { kept, stats };
}

// Davlat: operator ro'yxatidagi mos yozuvlar — aniq nom ("Малайзия") va uning bo'laklari ("Малайзия (Лангкави)",
// "Вьетнам - Фукуок"). 2026-12-11 gacha faqat birinchi aniq mos yozuv olinardi: operator davlatni bir nechta yo'nalishga
// bo'lsa, qolganlari umuman so'ralmasdi. Endi hammasi (ko'pi bilan MAX_STATES); nomi boshqa so'z bilan boshlanadigan
// (boshqa davlat) olinmaydi.
const MAX_STATES = 3;
function statesFor(list, country) {
  const want = (COUNTRY_RU[country] || []).map(norm);
  const exact = list.filter(s => want.includes(norm(s.title)));
  const variant = list.filter(s => !exact.includes(s) && want.some(w => norm(s.title).startsWith(w + ' ')));
  const all = exact.concat(variant);
  return { use: all.slice(0, MAX_STATES), skipped: all.slice(MAX_STATES) };
}
const sumStats = (list) => {
  const out = { pages: 0, read: 0, parsed: 0, kept: 0, drop: {} };
  list.forEach(st => {
    if (!st) return;
    ['pages', 'read', 'parsed', 'kept'].forEach(k => { out[k] += st[k] || 0; });
    Object.entries(st.drop || {}).forEach(([k, v]) => { out.drop[k] = (out.drop[k] || 0) + v; });
    Object.entries(st.paxDropped || {}).forEach(([k, v]) => { out.paxDropped = out.paxDropped || {}; out.paxDropped[k] = (out.paxDropped[k] || 0) + v; });
    if (st.streams) out.streams = (out.streams || []).concat(st.streams);
  });
  return out;
};

// Tekshirish skripti uchun (scripts/agent-check.js --probe): operator sahifasi ochiladimi, qancha vaqtda, jo'nash shahri
// topiladimi va shu shahardan qaysi davlatlar sotiladi. Narx so'ralmaydi; login/parol chiqarilmaydi.
async function probe(op, from = 'tas') {
  const t0 = Date.now();
  const out = {};
  const signal = AbortSignal.timeout(TIMEOUT);
  // Sahifa qaytadan ochiladi (keshdagi sessiya ochilish vaqtini 0 deb ko'rsatmasin)
  sessions.delete((op.authKey || op.id) + '|search_tour');
  try {
    const s = await session(op, signal);
    out.pageMs = Date.now() - t0;
    out.towns = s.towns.length;
    if (s.loginWall) out.loginWall = true;
    const want = (FROM_RU[from] || FROM_RU.tas).map(norm);
    const town = s.towns.find(t => want.includes(norm(t.title)));
    out.departure = town ? town.title : null;
    if (!town) out.townsSample = s.towns.slice(0, 8).map(t => t.title);
    if (town) {
      const t1 = Date.now();
      out.states = (await states(op, town.inc, signal)).map(x => x.title);
      out.statesMs = Date.now() - t1;
    }
  } catch (error) {
    out.error = error.code || error.name || 'error';
    if (error.status) out.http = error.status;
    out.ms = Date.now() - t0;
  }
  return out;
}

async function search(op, q) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), limitOf(op));
  const started = Date.now();
  // phase — xato qaysi bosqichda bo'ldi: meta (sahifa ochish, shahar/davlat ro'yxati) yoki search (narx sahifalari)
  let phase = 'meta';
  try {
    const town = await departure(op, q.from, ctl.signal);
    if (!town) return { offers: [], note: 'no_departure' };
    const stateList = await states(op, town.inc, ctl.signal);
    const { use, skipped } = statesFor(stateList, q.country);
    // Sahifa ochish va yo'nalish ro'yxatlari (shahar, davlat) — "navigatsiya" bosqichi; keshda bo'lsa ~0
    const metaMs = Date.now() - started;
    phase = 'search';
    // Bizda bu davlat nomining moslamasi yo'q — "operator sotmaydi" emas (no_mapping); bor bo'lsa-yu ro'yxatda yo'q — no_country
    if (!use.length) {
      // Tashxis (LIVE_AGENT_DEBUG=1): qaysi shahar tanlandi va operator qaysi davlatlarni berdi — Turkiya boshqa nom bilan bormi yoki umuman yo'qmi
      if (process.env.LIVE_AGENT_DEBUG === '1') {
        try { console.log('[AGENTDBG]', op.id, 'no_country · shahar=' + (town.title || town.inc) + ' · davlatlar: ' + (stateList || []).map(s => s.title).join(' | ').slice(0, 700)); } catch (e) {}
      }
      return { offers: [], note: (COUNTRY_RU[q.country] || []).length ? 'no_country' : 'no_mapping',
        stats: { timing: { metaMs, totalMs: Date.now() - started } } };
    }
    if (use.length === 1 && !skipped.length) return await searchState(op, q, town, use[0], ctl, started, metaMs);
    // Bir nechta yo'nalish: har biri alohida; bittasi xato bersa — qolganlari natijasi qoladi (qisman)
    const parts = await Promise.all(use.map(st => searchState(op, q, town, st, ctl, started, metaMs).then(r => ({ r }), error => ({ error }))));
    const ok = parts.filter(p => p.r).map(p => p.r);
    if (!ok.length) throw parts[0].error;
    const offers = [].concat(...ok.map(r => r.offers));
    const more = ok.some(r => r.more);
    const notes = ok.map(r => r.note);
    const stats = Object.assign(sumStats(ok.map(r => r.stats)), { states: use.map(s => s.title), statesSkipped: skipped.map(s => s.title),
      timing: { metaMs, totalMs: Date.now() - started } });
    const note = offers.length ? '' : notes.every(n => n === 'closed') ? 'closed' : notes.every(n => n === 'no_hotel') ? 'no_hotel'
      : notes.every(n => n === 'no_city') ? 'no_city' : 'empty';
    const stopped = ok.find(r => r.incomplete && r.stoppedBy);
    const incomplete = ok.some(r => r.incomplete) || parts.some(p => p.error) || skipped.length > 0;
    return { offers, note, more, next: more ? Math.max(...ok.filter(r => r.more).map(r => r.next || 2)) : undefined,
      cityApplied: ok.every(r => r.cityApplied), incomplete, stoppedBy: incomplete ? (stopped ? stopped.stoppedBy : parts.some(p => p.error) ? 'error' : null) : null, stats };
  } catch (error) {
    if (error && typeof error === 'object' && !error.phase) Object.assign(error, { phase, phaseMs: Date.now() - started });
    throw error;
  } finally {
    clearTimeout(timer);
    ctl.abort();          // xato bilan chiqilganda ortda qolgan so'rovlar (qo'shni kunlar) ham to'xtaydi
  }
}

// "Yana yuklash" uchun: bitta kun qidiruvida qaysi oqimlar (kirish = kun / kun+1) faol edi (1 soat)
const plans = new Map();
const PLAN_TTL = 3600000;
const planKey = (op, q, st) => [op.authKey || op.id, q.from, q.country, st.inc, q.date, q.nights, q.adults, (q.childAges || []).join('.'), q.hotel || '', q.city || ''].join('|');

// Bitta yo'nalish (SAMO STATEINC) bo'yicha qidiruv
async function searchState(op, q, town, st, ctl, started, metaMs = 0) {
  {
    const timed = (stats, t) => Object.assign(stats, { timing: Object.assign({ metaMs }, t || {}, { totalMs: Date.now() - started }) });
    // Mehmonxona nomi berilgan bo'lsa — operatorning o'zida shu mehmonxonalar bo'yicha qidiruv (natija 1-sahifaga sig'adi)
    const matchHotel = q.hotel ? hotelMatcher(q.hotel) : null;
    let hotelIds = null;
    if (matchHotel) {
      // Aynan shu nomli mehmonxona bo'lsa — faqat u (o'xshash nomlilar, masalan boshqa kurortdagi filiali, qo'shilmaydi)
      const matched = (await hotelsOf(op, town.inc, st.inc, ctl.signal)).filter(h => matchHotel(h.name));
      hotelIds = preferSameHotel(matched, q.hotel, h => h.name).map(h => h.id).slice(0, 40);
      if (!hotelIds.length) return { offers: [], note: 'no_hotel' };
    }
    // Shahar (kurort) tanlangan bo'lsa — operatorning o'z TOWNS filtri bilan (tumanlarni operator o'zi biladi)
    let towns = null, cityByName = null;
    if (q.city) {
      const match = cityMatcher(q.city, q.country);
      if (!match) return { offers: [], note: 'no_city' };
      const meta = await within(stateMeta(op, town.inc, st.inc, ctl.signal).catch(() => null), META_WAIT_MS);
      if (meta && meta.towns.length) {
        towns = townKeys(meta.towns, match);
        if (!towns.length) return { offers: [], note: 'no_city' };
      } else cityByName = match;     // ro'yxat hali yo'q (sekin operator) yoki sahifadan o'qilmadi — filtrsiz qidiruv, shahar nomi bo'yicha
                                     // saralash ("no_city" faqat operatorning shaharlar ro'yxati bor va unda bu shahar yo'q bo'lsa)
    }
    const ages = (q.childAges || []).slice(0, 4);
    // Ko'pi bilan 7 qiymat (q.nights..q.nights+6): FUN&SUN kengrog'ini "Уменьшите интервал ... до 7" bilan rad etadi (2026-12-10)
    const nightsTo = Number(q.nightsTo) > q.nights ? Math.min(Number(q.nightsTo), q.nights + 6) : q.nights;
    const shift = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const tomorrow = shift(new Date().toISOString().slice(0, 10), 1);
    const beg = shift(q.date, -(q.window || 0)) < tomorrow ? tomorrow : shift(q.date, -(q.window || 0));
    const end = shift(q.date, q.window || 0);
    const qsFor = (from, till) => {
      const qs = new URLSearchParams({
        samo_action: 'PRICES', TOWNFROMINC: town.inc, STATEINC: st.inc, TOURINC: '0', FREIGHTTYPE: '0',
        // Tunlar oralig'i (moslashuvchan qidiruv): q.nightsTo — yo'q bo'lsa aynan q.nights
        CHECKIN_BEG: ymd(from), CHECKIN_END: ymd(till), NIGHTS_FROM: String(q.nights), NIGHTS_TILL: String(nightsTo),
        ADULT: String(q.adults), CHILD: String(ages.length), CURRENCY: '2',
        // Operator saytining o'z sukut filtrlari: FREIGHT=1 — "есть места на рейсы", FILTER=1 — "нет остановки продажи".
        // 2026-12-22: ularsiz SAMO reysida joyi yo'q / sotuvi yopiq turlarni ham qaytaradi (FUN&SUN Vyetnam 11-fevral:
        // operator saytida "Нет данных", TezBooking'da esa 1000+ Nyachang GDS paketi). Endi sayt agentga ko'rsatadigan
        // paketlargina olinadi — har qanday sana va har qanday SAMO operatori uchun.
        FREIGHT: '1', FILTER: '1', PRICEPAGE: '1', DOLOAD: '1'
      });
      ages.forEach((a, i) => qs.set('AGES' + (i + 1), String(a)));
      if (ages.length) qs.set('AGES', ages.join(','));
      if (hotelIds) { qs.set('HOTELS', hotelIds.join(',')); qs.set('HOTELS_ANY', '0'); }
      if (towns) { qs.set('TOWNS', towns.join(',')); qs.set('TOWNS_ANY', '0'); }
      return qs.toString();
    };
    const deadline = started + limitOf(op) - 12000;
    const page = Math.max(1, q.page || 1);
    // Jo'nash oralig'i (q.dateTo): SAMO filtri mehmonxonaga KIRISH sanasi (CHECKIN), jo'nash emas — tunda uchadigan reysda
    // kirish ertasi kuni bo'ladi. Shuning uchun kirish [date .. dateTo+1] so'raladi va paket jo'nash sanasi (reys sanasi;
    // yo'q bo'lsa kirish sanasi) bo'yicha [date .. dateTo] ga filtrlanadi. Sahifalar vaqtida kelmasa — natija qisman.
    // Filtr bosqichlari (funnel): sana, tunlar, mehmonxona, shahar — har biri qancha paketni tushirgani alohida sanaladi
    const commonChecks = [
      ['nights', o => o.nights >= q.nights && o.nights <= nightsTo],
      ['pax', o => paxMatches(o.pax, q.adults, ages)],            // operator so'ralgan tarkibni emas, boshqasini qaytarsa
      ['hotel', o => !matchHotel || matchHotel(o.hotel)],          // operator filtrni e'tiborsiz qoldirsa ham — faqat so'ralgan mehmonxona
      ['city', o => !cityByName || cityByName(o.city) || cityByName(o.hotel)]
    ];
    if (q.dateTo) {
      // Oraliq operator ruxsat etganidan uzun bo'lsa (FUN&SUN: 10 kun) — bo'laklarga bo'lib (rangePages)
      const res = await rangePages(op, qsFor, q.date < tomorrow ? tomorrow : q.date, shift(q.dateTo, 1), page,
        pageCount(op.id, page > 1 ? MORE_PAGES : MAX_PAGES), ctl.signal, deadline);
      if (res.closed) return { offers: [], note: 'closed', stats: funnel(res, [], []).stats };
      const f = funnel(res, res.rows, [['date', o => { const day = o.depDate || o.checkIn; return day >= q.date && day <= q.dateTo; }]].concat(commonChecks));
      const offers = f.kept;
      return { offers, note: offers.length ? '' : 'empty', more: !!res.more, next: res.next, cityApplied: !!towns,
        incomplete: !!res.incomplete, stoppedBy: res.incomplete ? res.stop || null : null, stats: timed(f.stats, null) };   // more — "Operatordan yana yuklash" (page = next, o'sha oraliq bilan)
    }
    // Tanlangan kun — alohida so'rov va to'liq (eng arzonidan boshlab sahifalar). Oldin ±3 kun bitta so'rovda edi:
    // narx bo'yicha saralangan 5 sahifaning faqat ~1/7 qismi tanlangan kunga tushardi (Easybooking: 2370 tadan 19 tasi).
    const dayOk = q.date >= tomorrow;
    // Qo'shni kunlar so'rovi tanlangan kunning birinchi sahifasidan keyin boshlanadi (u bilan raqobatlashmasin)
    let firstDone;
    const firstPage = new Promise(resolve => { firstDone = resolve; });
    // Ustuvorlik: tanlangan kunning 1-sahifasi → qo'shni kunlarning 1-so'rovlari → tanlangan kunning qolgan sahifalari.
    // (2026-12-06: hammasi birdan ketganda sekin operatorda qo'shni kunlar vaqt chegarasida uzilib, ularning arzonroq
    // paketlari umuman chiqmasdi; tanlangan kunning qimmatroq sahifalari esa "Operatordan yana yuklash" bilan ham olinadi.)
    const wantNeighbors = page === 1 && !!q.window && dayOk;
    let neighborsFirstDone = () => {};
    const neighborsFirst = wantNeighbors ? new Promise(resolve => { neighborsFirstDone = resolve; }) : null;
    // Tanlangan JO'NASH kuni d. SAMO filtri — kirish sanasi (CHECKIN). Kunduzgi reysda kirish = d (Turkiya, BAA; Kompas
    // Malayziya 2026-12-10 jonli sinovida ham reys sanasi = kirish sanasi edi). Ayrim operator va reyslarda esa kirish = d+1
    // (tunda uchib, ertasi kuni kiradi) — bunday paketlar "kirish = d" so'rovida umuman kelmaydi.
    // Shuning uchun: A — kirish = d (avvalgidek); B — kirish = d+1, faqat d da jo'naydiganlari. B faqat A ning 1-sahifasida
    // tungi reys belgisi (reys sanasi < kirish sanasi) bor yoki A bo'sh bo'lsa so'raladi — kunduzgi reysli yo'nalishda
    // so'rovlar soni o'zgarmaydi. Sahifa "foydali" — unda d da jo'naydiganlar kamida 10% (aks holda keyingi sahifalar so'ralmaydi).
    const d = q.date, d1 = shift(q.date, 1);
    const departingD = (rows) => rows.filter(r => (r.depDate || r.checkIn) === d).length;
    const useful = (rows) => departingD(rows) >= Math.max(1, Math.ceil(rows.length * 0.1));
    const overnight = (rows) => rows.some(r => r.depDate && r.checkIn && r.depDate < r.checkIn);
    const bActive = (b) => !!(b && b.more && !b.useless && departingD(b.rows) > 0);
    const streamOf = (name, day, r) => ({ name, checkIn: day, pages: r.pages || 0, read: r.read || 0, more: !!r.more, useless: !!r.useless,
      incomplete: !!r.incomplete, ...(r.error ? { error: r.error } : {}) });
    const pk = planKey(op, q, st);
    const plan = page > 1 ? plans.get(pk) : null;
    const planOk = plan && Date.now() - plan.at < PLAN_TTL ? plan : null;
    let firstRows = null;
    const keepA = (rows) => { if (!firstRows) firstRows = rows; return useful(rows); };
    const wantA = dayOk && (page === 1 || !planOk || planOk.a);
    const dayP = wantA ? pages(op, qsFor(q.date, q.date), planOk ? planOk.aNext || page : page, pageCount(op.id, page > 1 ? MORE_PAGES : MAX_PAGES), ctl.signal, deadline, firstDone, undefined, neighborsFirst, { keep: keepA }) : null;
    if (!wantA) firstDone();
    // B: 1-qidiruvda — A ning 1-sahifasiga qarab; "Yana yuklash"da — reja bo'yicha (reja yo'q bo'lsa — ikkalasi)
    // NIGHT_STREAM o'chiq bo'lsa (sukut) — B umuman so'ralmaydi: operatorga faqat bitta so'rov
    const bP = !NIGHT_STREAM ? null : !dayOk ? null : (page === 1
      // A ning 1-sahifasi kelmadi (xato / "временно недоступен") — B ham so'ralmaydi; A bo'sh yoki tungi reys belgisi — so'raladi
      ? firstPage.then(() => firstRows === null || (firstRows.length && !overnight(firstRows)) ? null
        : pages(op, qsFor(d1, d1), 1, pageCount(op.id, MAX_PAGES), ctl.signal, deadline, null, undefined, null, { keep: useful }))
      : (!planOk || planOk.b ? pages(op, qsFor(d1, d1), planOk ? planOk.bNext || page : page, pageCount(op.id, MORE_PAGES), ctl.signal, deadline, null, undefined, null, { keep: useful }) : Promise.resolve(null)))
      .catch(error => ({ rows: [], more: false, next: 1, incomplete: true, pages: 0, read: 0, parsed: 0, error: error.code || error.name || 'error' })) ;
    // Qo'shni kunlar (sayt kunlar tasmasi): har kunning eng arzonlari.
    // Oldin ±window bitta so'rovda, faqat 1-sahifa olinardi. Operator qatorlarni sana bo'yicha tartiblasa, 1-sahifa oldingi
    // kunlar bilan to'lib, keyingi kunlar umuman kelmasdi (2026-12-05, Kompas, Maldiv 9–15 dek: 1-sahifa = 100 qator —
    // 9-dek 46, 10-dek 36, 11-dek 18; 14-dekdagi $2316 lik paket tasmada "—" edi). Endi tanlangan kundan oldingi va keyingi
    // kunlar alohida oraliq (aroundRange): sahifa to'lib, oraliq oxiriga yetmagan bo'lsa — oxirgi kelgan kundan keyingi
    // kundan boshlab yana bitta sahifa (oraliqqa ko'pi bilan WINDOW_STEPS=2 so'rov — operatorga so'rov ko'paymasin).
    let windowP = null;
    if (page === 1 && (q.window || !dayOk)) {
      if (!dayOk) {
        windowP = firstPage.then(() => pages(op, qsFor(beg, end), 1, MAX_PAGES, ctl.signal, deadline));
      } else {
        const ranges = [[beg, shift(q.date, -1)], [shift(q.date, 1), end]].filter(([a, b]) => a <= b);
        const steps = pageCount(op.id, WINDOW_STEPS);
        const firstSteps = ranges.map(() => { let r; const p = new Promise(resolve => { r = resolve; }); return { p, r }; });
        Promise.all(firstSteps.map(x => x.p)).then(neighborsFirstDone);
        if (!ranges.length) neighborsFirstDone();
        windowP = firstPage.then(() => Promise.all(ranges.map(([a, b], i) =>
          aroundRange(op, qsFor, a, b, steps, ctl.signal, deadline, undefined, firstSteps[i].r).catch(() => { firstSteps[i].r(); return { rows: [] }; }))))
          .then(parts => ({ rows: [].concat(...parts.map(x => x.rows)) }));
      }
    }
    const day = dayP ? await dayP : { rows: [], more: false, next: 1, pages: 0, read: 0, parsed: 0 };
    const B = bP ? await bP : null;
    if (B && B.error && !day.rows.length && !(windowP)) { throw Object.assign(new Error('supplier request failed'), { code: B.error }); }
    const around = windowP ? await windowP : { rows: [], pages: 0, read: 0, parsed: 0 };
    // B oqimidan faqat d da jo'naydiganlari (d+1 da jo'naydigan kunduzgi reyslar — o'sha kunning qidiruvi); qolganlari "date"
    const bRows = B ? B.rows : [];
    const tally = { pages: (day.pages || 0) + (around.pages || 0) + (B ? B.pages || 0 : 0), read: (day.read || 0) + (around.read || 0) + (B ? B.read || 0 : 0),
      parsed: (day.parsed || 0) + (around.parsed || 0) + (B ? B.parsed || 0 : 0) };
    if (day.closed) return { offers: [], note: 'closed', stats: funnel(tally, [], []).stats };
    const seen = new Set(day.rows.map(rowKey));
    const bNew = bRows.filter(r => !seen.has(rowKey(r)));
    bNew.forEach(r => seen.add(rowKey(r)));
    const aroundNew = around.rows.filter(r => (!dayOk || r.checkIn !== q.date) && !seen.has(rowKey(r)));
    const rows = day.rows.concat(bNew, aroundNew);
    // Qo'shni kunlar so'rovida kelgan tanlangan kun qatorlari va takrorlar — funnel'da "dup" (parsed − rows).
    // Sana: kirish tanlangan oynada (bir kun oldin uchib shu kun kiradigan — saytda "Yaqin sanalar") yoki jo'nash shu oynada
    const f = funnel(tally, rows, [['date', o => (o.checkIn >= beg && o.checkIn <= end) || ((o.depDate || o.checkIn) >= beg && (o.depDate || o.checkIn) <= end)]].concat(commonChecks));
    const offers = f.kept;
    // more/next: tanlangan kun bo'yicha operatorda yana paketlar bor (keyingi so'rov: page = next)
    const bOn = bActive(B);
    const more = !!(dayOk && ((day.more && !day.useless) || bOn));
    const next = Math.max(day.more && !day.useless ? day.next || 0 : 0, bOn ? B.next || 0 : 0);
    if (dayOk) {
      plans.set(pk, { at: Date.now(), a: !!(day.more && !day.useless), b: bOn, aNext: day.next || 0, bNext: B ? B.next || 0 : 0 });
      if (plans.size > 2000) plans.delete(plans.keys().next().value);
    }
    // Tungi reys oqimi (B) ishlagan bo'lsa — hisobda ikkala oqim alohida (kirish = d va kirish = d+1)
    const stats = B ? Object.assign(f.stats, { streams: [streamOf('checkIn=d', q.date, day), Object.assign(streamOf('checkIn=d+1', d1, B), { departingD: departingD(B.rows) })] }) : f.stats;
    const incomplete = !!(day.incomplete || (B && B.incomplete));
    const stoppedBy = !incomplete ? null : day.incomplete ? day.stop || null : (B && (B.stop || B.error)) || null;
    return { offers, note: offers.length ? '' : 'empty', more, next: more ? Math.max(2, next) : undefined, cityApplied: !!towns,
      incomplete, stoppedBy, stats: timed(stats, day.timing) };
  }
}

// ---------- Faqat mehmonxona (search_hotel): reyssiz narx ----------
// q = { country, date, nights, adults, childAges, window }
async function searchHotels(op, q) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), limitOf(op));
  const started = Date.now();
  try {
    let s;
    try { s = await session(op, ctl.signal, 'search_hotel'); }
    catch (e) { if (e.status === 404) return { offers: [], note: 'no_page' }; throw e; }   // operatorda "faqat mehmonxona" sahifasi yo'q
    const want = (COUNTRY_RU[q.country] || []).map(norm);
    let st = s.states.find(x => want.includes(norm(x.title)));
    if (!st) st = options(await samo(op, 'samo_action=STATEINC', ctl.signal, 'search_hotel'), 'STATEINC').find(x => want.includes(norm(x.title)));
    if (!st) return { offers: [], note: 'no_country' };
    const tm = tomorrowIso();
    const beg = shiftIso(q.date, -(q.window || 0)) < tm ? tm : shiftIso(q.date, -(q.window || 0));
    const end = shiftIso(q.date, q.window || 0);
    const ages = (q.childAges || []).slice(0, 4);
    const qsFor = (from, till) => {
      const qs = new URLSearchParams({
        samo_action: 'PRICES', STATEINC: st.inc, TOURINC: '0', CHECKIN_BEG: ymd(from), CHECKIN_END: ymd(till),
        NIGHTS_FROM: String(q.nights), NIGHTS_TILL: String(q.nights), ADULT: String(q.adults), CHILD: String(ages.length),
        CURRENCY: '2', PRICEPAGE: '1', DOLOAD: '1'
      });
      ages.forEach((a, i) => qs.set('AGES' + (i + 1), String(a)));
      return qs.toString();
    };
    const deadline = started + limitOf(op) - 12000;
    // Oldin butun oyna (±window) bitta so'rovda, 1-sahifa edi: sahifa oldingi kunlar bilan to'lsa, tanlangan kun ham
    // qisman yoki umuman kelmasdi. Endi tanlangan kun alohida (2 sahifagacha), qo'shni kunlar — turlar qidiruvidagidek.
    const dayOk = q.date >= tm;
    let rows = [];
    if (dayOk) {
      const day = await pages(op, qsFor(q.date, q.date), 1, pageCount(op.id, 2), ctl.signal, deadline, null, 'search_hotel');
      if (day.closed) return { offers: [], note: 'closed' };
      rows = day.rows;
      if (q.window) {
        const ranges = [[beg, shiftIso(q.date, -1)], [shiftIso(q.date, 1), end]].filter(([a, b]) => a <= b);
        const parts = await Promise.all(ranges.map(([a, b]) =>
          aroundRange(op, qsFor, a, b, pageCount(op.id, WINDOW_STEPS), ctl.signal, deadline, 'search_hotel').catch(() => ({ rows: [] }))));
        const seen = new Set(rows.map(rowKey));
        parts.forEach(x => x.rows.forEach(r => { if (!seen.has(rowKey(r))) { seen.add(rowKey(r)); rows.push(r); } }));
      }
    } else {
      const all = await pages(op, qsFor(beg, end), 1, 1, ctl.signal, deadline, null, 'search_hotel');
      if (all.closed) return { offers: [], note: 'closed' };
      rows = all.rows;
    }
    const offers = rows.filter(o => o.checkIn >= beg && o.checkIn <= end && o.nights === q.nights);
    return { offers, note: offers.length ? '' : 'empty' };
  } finally { clearTimeout(timer); ctl.abort(); }
}

// ---------- Aviachiptalar (tickets): charter va blok reyslar ----------
// q = { to (davlat kodi), from, date, ret|null, adults, childAges, cabin: eco|bus, window }
const dmyOf = (iso) => iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.' + iso.slice(0, 4);
const isoOfDmy = (s) => { const m = String(s || '').match(/^(\d{2})\.(\d{2})\.(\d{4})$/); return m ? m[3] + '-' + m[2] + '-' + m[1] : ''; };
const minutes = (hhmm) => { const m = String(hhmm || '').match(/(\d+):(\d+)/); return m ? +m[1] * 60 + +m[2] : 0; };
// Reys bor kunlar: datePicker({"start":"19.11.2026","valid":"0001000..."}) — har bir raqam bitta kun
function validDays(js, ctl) {
  const m = js.match(new RegExp('controls\\.' + ctl + '\\)\\.datePicker\\(\\{[^}]*?"start":"([^"]+)","valid":"([0-9]+)"'));
  if (!m) return [];
  const start = isoOfDmy(m[1]), out = [];
  for (let i = 0; i < m[2].length; i++) if (m[2][i] !== '0') out.push(shiftIso(start, i));
  return out;
}
// Qayerga uchish mumkin: davlatlar bo'yicha guruhlangan shaharlar
function destGroups(js) {
  const m = js.match(/controls\.TOWNTOINC\)\.addOptions\(\s*\[([\s\S]*?)\]\s*\);/);
  if (!m) return [];
  return [...m[1].matchAll(/\{title:\s*'([^']*)',\s*children:\s*\[([\s\S]*?)\]\s*\}/g)].map(g => ({
    country: unescapeJs(g[1]),
    towns: [...g[2].matchAll(/inc:\s*'([\d.]+)',\s*title:\s*'([^']*)'/g)].map(x => ({ inc: x[1].split('.')[0], title: unescapeJs(x[2]) }))
  }));
}
// "marker = [ ... ]" dagi JSON massivni qavslarni sanab ajratish (satr ichidagi qavslar hisobga olinmaydi)
function jsonArrayAfter(js, marker) {
  let i = js.indexOf(marker);
  if (i < 0) return null;
  i = js.indexOf('[', i);
  if (i < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let j = i; j < js.length; j++) {
    const c = js[j];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') { depth--; if (depth === 0) { try { return JSON.parse(js.slice(i, j + 1)); } catch (e) { return null; } } }
  }
  return null;
}
function seatsCode(status, text) {
  const code = typeof status === 'number' || /^\d+$/.test(String(status)) ? Number(status) : null;
  if (/нет мест/i.test(text || '') || code === 0) return 'none';
  if (/мало/i.test(text || '') || code === 3) return 'few';
  return 'unknown';
}
async function searchFlights(op, q) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), limitOf(op));
  try {
    let s;
    try { s = await session(op, ctl.signal, 'tickets'); }
    catch (e) { if (e.status === 404) return { offers: [], note: 'no_page' }; throw e; }   // operatorda aviachipta sahifasi yo'q
    const wantFrom = (FROM_RU[q.from] || FROM_RU.tas).map(norm);
    const from = s.towns.find(t => wantFrom.some(w => norm(t.title).indexOf(w) === 0));
    if (!from) return { offers: [], note: 'no_departure' };
    const fromInc = from.inc.split('.')[0];
    const want = (COUNTRY_RU[q.to] || []).map(norm);
    const groups = destGroups(await samo(op, 'samo_action=TOWNFROMINC&TOWNFROMINC=' + fromInc, ctl.signal, 'tickets'));
    const towns = [].concat(...groups.filter(g => want.includes(norm(g.country))).map(g => g.towns)).slice(0, 3);
    if (!towns.length) return { offers: [], note: 'no_country' };
    const w = q.window || 0;
    const tm = tomorrowIso();
    const beg = shiftIso(q.date, -w) < tm ? tm : shiftIso(q.date, -w), end = shiftIso(q.date, w);
    const offers = [];
    for (const town of towns) {
      // Reys bor kunlardan tanlangan sanaga eng yaqinini olamiz (charter har kuni uchmaydi)
      const days = validDays(await samo(op, `samo_action=TOWNTOINC&TOWNFROMINC=${fromInc}&TOWNTOINC=${town.inc}`, ctl.signal, 'tickets'), 'CHECKIN')
        .filter(d => d >= beg && d <= end);
      if (!days.length) continue;
      const near = days.slice().sort((a, b) => Math.abs(Date.parse(a) - Date.parse(q.date)) - Math.abs(Date.parse(b) - Date.parse(q.date)))[0];
      const ages = (q.childAges || []).slice(0, 3);
      const p = new URLSearchParams({
        samo_action: 'PRICES', TOWNFROMINC: fromInc, TOWNTOINC: town.inc, CHECKIN: dmyOf(near), CHECKIN_DELTA: String(Math.max(w, 1)),
        ADULT: String(q.adults), CHILD: String(ages.length), CLASS: q.cabin === 'bus' ? '1' : '0', AIRLINE: '0', CURRENCYINC: '2',
        DIRECT_FLIGHT: '0', YESPLACES: '1'
      });
      ages.forEach((a, i) => p.set('age' + (i + 1), String(a)));
      if (q.ret) { p.set('ONEWAY', '0'); p.set('FREIGHTBACK', '1'); p.set('CHECKOUT', dmyOf(q.ret)); p.set('CHECKOUT_DELTA', String(Math.max(w, 1))); }
      else { p.set('ONEWAY', '1'); p.set('FREIGHTBACK', '0'); }
      const js = await samo(op, p.toString(), ctl.signal, 'tickets');
      const list = jsonArrayAfter(js, 'samo.priceAirlines');
      if (!list) continue;
      list.forEach(f => {
        if (+f.CurrencyInc !== 2) return;
        const date = isoOfDmy(f.DateBeg);
        if (!date || date < beg || date > end) return;
        const back = q.ret && f.DateBegBack ? {
          date: isoOfDmy(f.DateBegBack), no: f.FreightNameBack, dep: minutes(f.SrcTimeBack), arr: minutes(f.TrgTimeBack), dur: minutes(f.FlyTimeBack),
          fromCode: f.SrcPortAliasBack, toCode: f.TrgPortAliasBack, seats: seatsCode(f.BlockStatusOut, f.BlockCountOut)
        } : null;
        if (q.ret && !back) return;
        const seats = seatsCode(f.BlockStatusIn, f.BlockCountIn);
        if (seats === 'none' || (back && back.seats === 'none')) return;
        offers.push({
          opId: op.id, freight: String(f.FreightInc) + (back ? '-' + f.FreightIncBack : ''), airline: f.PartnerInName || '', no: f.FreightName || '',
          aircraft: f.TranTypeNameIn || '', fromCode: f.SrcPortAlias, fromCity: f.SrcTownName, toCode: f.TrgPortAlias, toCity: f.TrgTownName,
          date, dep: minutes(f.SrcTime), arr: minutes(f.TrgTime), dur: minutes(f.FlyTimeTo), back,
          price: Math.round(+f.TotalCost), seats: back && back.seats === 'few' ? 'few' : seats, bagKg: null, direct: null
        });
      });
    }
    return { offers, note: offers.length ? '' : 'empty' };
  } finally { clearTimeout(timer); }
}

module.exports = {
  _limitOf: limitOf, _uzOnly: uzOnly, paxMatches, UZ_ONLY,
  search: uzOnly(search), searchHotels: uzOnly(searchHotels), statesFor, withLang, probe, searchFlights: uzOnly(searchFlights), parseRows, derivedDep, parseTowns, townKeys, mealCode, seatsCode, seatsOf, COUNTRY_RU, FROM_RU, GDS_RE,
  logon, authCookie, authStatus, resetAuth, mergeCookies, isVerificationChallenge, setBudget, supplierRejection, splitRange,
  // Diagnostika (operatorning o'z ro'yxatlari: jo'nash shaharlari, davlatlar)
  departure, states
};
