/*
 * TezBooking — operator live-search API.
 *
 * A request is validated and cached, then dispatched to the configured SAMO adapters
 * under shared global and per-operator concurrency limits. A failed source never
 * prevents partial results from the remaining sources.
 *
 * Paket tarkibi:
 *   Uchish sanasi va soati — tur qatorining o'zidan (samo.js → dep, depDate). GDS paketlar — gds: true.
 *   Mehmonxonalar: operatorda "faqat mehmonxona" qidiruvi yo'q yoki bo'sh bo'lsa, mehmonxona tur paket ichidan olinadi
 *                  (fromTour: true). Chipta narxi ma'lum bo'lsa — narx = paket − chipta; aks holda narx — paket narxi
 *                  (withFlight: true, saytda "narx aviareys bilan" deb yoziladi — o'ylab topilgan bo'linma yo'q).
 *   LIVE_TOUR_TICKETS=1 (sukut bo'yicha o'chiq) — operatorning alohida aviachiptalar sahifasidan mos reysni olib, chipta narxini
 *                  biriktirishga urinadi. 2026-11-24 dagi sinovda operatorlarning ochiq chipta sahifalari charter reys qaytarmadi,
 *                  paket tarkibi (samo_action=CONTENT) ham narxni bo'lib bermaydi — shu sabab sukut bo'yicha o'chiq
 *                  (operatorlarga ortiqcha so'rov yubormaslik uchun).
 */
'use strict';

const samo = require('./samo');
const { createAgentPace } = require('./agent-pace');
const { hasCredentials } = require('./credentials');
const pegas = require('./pegas');
const asialuxe = require('./asialuxe');
const anex = require('./anex');
const { createConcurrencyLimiter, createRateLimiter } = require('./limits');
const { parseLiveQuery } = require('./validation');
const { createLastGood } = require('./last-good');
const { runBackground } = require('./bg');

// Bazadagi natijaning "avlodi": operator qidiruvi mantig'i o'zgarganda oshiriladi. Eski avlod natijasi bazadan yangi
// natija sifatida berilmaydi (operator qayta so'raladi) va rejali yig'ish uni eskirgan deb oladi; operator bloklasa yoki
// javob bermasa — "eski natija" sifatida baribir ko'rsatiladi.
// 2: ±3 kun oynasi qo'shni kunlar bo'yicha alohida (2026-12-06). Oldingi natijalarda tanlangan kundan keyingi kunlar
//    yo'q edi (BAA 13-dek: FUN&SUN, Kazunion — 14–16-dek; FUN&SUN saytida 14-dek $1 132), ular esa 1–6 soat bazadan berilardi.
// 3: aniq narx (kasr bilan), tarif/"6+1"/jo'nash sanasi bo'yicha alohida paketlar, narxsiz qatorlar (2026-12-09). 2-avlod
//    natijalarida narx yaxlitlangan va tariflar bitta kalitga tushardi — deploy'dan keyin ular bazadan yangi deb berilardi.
// 4: mehmonxona nomi butun so'z bo'yicha (Wyndham Grand ≠ Wyndham Garden Grandworld), Asialuxe oraliqning har kuni,
//    chipta faqat so'ralgan tunli paketga (2026-12-22). 3-avlod natijalarida Asialuxe boshqa mehmonxona paketini bergan —
//    deploy'dan keyin ular bazadan 1–6 soat davomida yangi/eski deb berilib, "Asialuxe'da yo'q paket" ko'rinib turardi.
const DATA_V = 11;  // 11: UZ-only operatorlar (Prestige, Selfie, Centrum) holati 'kengaytma kerak' (2026-12-23); 10: Asialuxe kirish sanasi
const INCOMPLETE_FRESH_MS = 10 * 60000;
const currentGen = (g) => !!g && g.v === DATA_V;

// Ulagichlar: SAMO (sukut), Pegas va Asialuxe (faqat agentlik logini bilan), ANEX (ochiq qidiruv, sukut bo'yicha o'chiq)
const ADAPTERS = { samo, pegas, asialuxe, anex };
const adapterOf = (op) => ADAPTERS[op && op.adapter] || samo;
const unsupported = async () => ({ offers: [], note: 'no_page' });
const DEFAULT_SEARCHES = {
  tours: (op, q) => adapterOf(op).search(op, q),
  hotels: (op, q) => (adapterOf(op).searchHotels || unsupported)(op, q),
  flights: (op, q) => (adapterOf(op).searchFlights || unsupported)(op, q)
};

// Narx bo'yicha (arzonidan); narxi yo'q paket (price null) — oxirida, 0 deb olinmaydi
const priceKey = (o) => (o && o.price > 0 ? o.price : Infinity);
const byPrice = (a, b) => { const x = priceKey(a), y = priceKey(b); return x === y ? 0 : x - y; };

const OPERATORS = [
  { id: 'prestige', name: 'Prestige', search: 'https://online.uz-prestige.com/search_tour' },
  { id: 'kazunion', name: 'Kazunion', search: 'https://online.kazunion.com/search_tour' },
  { id: 'selfie', name: 'Selfie Travel', search: 'https://b2b.selfietravel.kz/search_tour' },
  { id: 'savtour', name: 'Savtour', search: 'https://online.savtour.az/search_tour' },
  { id: 'vietratour', name: 'Vietratour', search: 'https://b2b.vietratour.com/search_tour' },
  { id: 'fstravel', name: 'FUN&SUN', search: 'https://b2b.fstravel.asia/search_tour' },
  { id: 'flykhiva', name: 'FlyKhiva', search: 'https://b2b.flykhiva.travel/search_tour' },
  { id: 'malva', name: 'Malva Tour', search: 'https://malvatouroperator.uz/search_tour' },
  { id: 'crystalbay', name: 'Crystal Bay', search: 'https://booking.crystalbay.com/search_tour' },
  { id: 'easybooking', name: 'Easybooking', search: 'https://tours.easybooking.uz/search_tour' },
  { id: 'kompas', name: 'Kompas Tour', search: 'https://online.uz.kompastour.com/search_tour' },
  { id: 'centrum', name: 'Centrum Holidays', search: 'https://online.centrum-holidays.com/search_tour' },
  // anex: SAMO emas — anextour.ru ochiq qidiruvi (server/live/anex.js). optIn: faqat .env da LIVE_ANEX=1 bo'lsa
  { id: 'anex', name: 'ANEX Tour', search: 'https://api.anextour.ru/search', site: 'https://anextour.ru/', adapter: 'anex', optIn: 'LIVE_ANEX' },
  // Aqua: 2026-12 da SAMO kabineti (online.aquatravelplus.com) yangi B2B portalga ko'chdi — agency.aqua-travelgroup.com
  // (OnlineMes, ochiq qidiruvi yo'q, faqat hamkor logini). SAMO orqali qidirib bo'lmaydi: off — qidiruvga yuborilmaydi
  // (har qidiruvda "manba bloklandi" bo'lib, vaqt olardi). .env dagi LIVE_ENABLED_OPERATORS da "aqua" qolsa ham server ishlaydi.
  // (backend v2api.aqua-travelgroup.com — hujjati ochiq emas; operatordan API yoki agentlik ruxsati kerak, endpoint taxmin qilinmaydi)
  { id: 'aqua', name: 'Aqua Travel Group', search: 'https://online.aquatravelplus.com/search_tour', off: 'moved:https://agency.aqua-travelgroup.com/' },
  // loginOnly: ochiq qidiruvi yo'q, faqat agentlik logini bilan (.env: OPERATOR_PEGAS_*, OPERATOR_ASIALUXE_*,
  // yoki tur firmaning o'z logini — admin panel → Tur firmalar → Operatorlar).
  { id: 'pegas', name: 'Pegas Touristik', search: 'https://uz.pegast.asia/PackageSearch', adapter: 'pegas', loginOnly: true },
  { id: 'asialuxe', name: 'Asialuxe Travel', search: 'https://b2b.asialuxe.uz/', adapter: 'asialuxe', loginOnly: true }
];
// Admin paneldan qo'shilgan operatorlar (server/operators.js) — platformasi ma'lum bo'lsagina qidiruvga ulanadi
const SEARCHABLE_PLATFORMS = new Set(['samo', 'pegas', 'asialuxe']);
// Sayt/bot qidiruvi bitta operatorni ko'pi bilan shuncha kutadi (Asialuxe sekin); qolganlar natijasi baribir qaytadi
const SITE_WAIT_MS = Number(process.env.LIVE_SITE_WAIT_MS) || 50000;
// Agent (kengaytma) operatori uchun uzunroq kutish: uxlagan kengaytma 1 daqiqalik alarm bilan uyg'onib so'rovni olguncha
// butun qidiruv uni "timeout" deb belgilamasin. Uyg'ongach keyingi so'rovlar tez bo'ladi (SW faol poll qiladi).
const AGENT_WAIT_MS = Number(process.env.LIVE_AGENT_SITE_WAIT_MS) || 75000;
// Firma kengaytmasi orqali ulagan operatorlar har qidiruvda JONLI (keshsiz) olinadi — "qidirilgan vaqtda agent kirib oladi".
// (Kesh ochiq operatorlar/server uchun qoladi.) O'chirish: LIVE_AGENT_FRESH=0.
const AGENT_FRESH = process.env.LIVE_AGENT_FRESH !== '0';
// Faqat kengaytma orqali qidirish — server (ochiq/public) usuli umuman ishlatilmaydi. Yoqish: LIVE_AGENT_ONLY=1.
const AGENT_ONLY = process.env.LIVE_AGENT_ONLY === '1';
// Paketlar operator saytlarida o'zgarib turadi (narx, joy, yangi paketlar): faol qidiruvlar har LIVE_REFRESH_MS da
// (sukut bo'yicha 5 daqiqa) fon rejimida operatorlardan qayta tortiladi. Faol — oxirgi LIVE_ACTIVE_MS ichida sayt, bot
// yoki agent so'ragan. Yangi natija kelguncha eskisi beriladi; 0 — fon yangilash o'chiq.
const REFRESH_MS = (() => { const v = Number(process.env.LIVE_REFRESH_MS); return Number.isFinite(v) && v >= 0 ? (v && Math.max(60000, v)) : 5 * 60000; })();
const ACTIVE_MS = Math.max(60000, Number(process.env.LIVE_ACTIVE_MS) || 30 * 60000);
const MAX_REFRESH = 30;                       // bir aylanishda ko'pi bilan shuncha qidiruv yangilanadi (operatorlarga yuklama)
const REFRESH_PARALLEL = 2;                   // fon yangilashda bir vaqtda nechta qidiruv
const CACHE_MS_NO_REFRESH = 10 * 60000;
// Bitta operatordan bitta so'rovda ko'pi bilan shuncha taklif. SAMO: tanlangan kun 6 × ~100 + qo'shni kunlar ~100,
// FS Travel sahifasi 1000; Pegas 500. Oldin 600 edi: FlyKhiva Turkiyasida tanlangan kunning bir qismi kesilib ketardi.
const PER_OP = Math.max(100, Math.min(5000, Number(process.env.LIVE_PER_OPERATOR) || 2000));
const MAX_CACHE = 300;
const ROUTES = { '/api/live/tours': 'tours', '/api/live/hotels': 'hotels', '/api/live/flights': 'flights' };

function envInteger(env, name, fallback, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(name + ' must be an integer');
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(name + ' must be between ' + min + ' and ' + max);
  }
  return value;
}

function configFromEnv(env = process.env) {
  return {
    globalConcurrency: envInteger(env, 'LIVE_GLOBAL_CONCURRENCY', 12, 1, 100),
    operatorConcurrency: envInteger(env, 'LIVE_OPERATOR_CONCURRENCY', 2, 1, 20),
    // Har bir tur qidiruvi operator boshiga 2 ta vazifa (tur + chipta) — navbat shunga mos kattaroq
    maxQueue: envInteger(env, 'LIVE_MAX_QUEUE', 200, 0, 10000),
    perClientRate: envInteger(env, 'LIVE_RATE_PER_MIN', 20, 1, 10000),
    globalRate: envInteger(env, 'LIVE_GLOBAL_RATE_PER_MIN', 300, 1, 100000),
    timeoutMs: envInteger(env, 'LIVE_TIMEOUT_MS', 40000, 1000, 120000),
    tourTickets: (env.LIVE_TOUR_TICKETS || '0').trim() === '1'
  };
}

function filterEnabledOperators(operators, env) {
  const raw = String(env.LIVE_ENABLED_OPERATORS || '').trim();
  // off — operator qidiruvga yaroqsiz (masalan boshqa tizimga ko'chgan): ro'yxatda nomi ma'lum, lekin so'ralmaydi
  // optIn — faqat .env da yoqilganda (yoki LIVE_ENABLED_OPERATORS da nomi yozilganda)
  if (!raw) return operators.filter(operator => !operator.off && (!operator.optIn || String(env[operator.optIn] || '').trim() === '1'));
  const requested = new Set(raw.split(',').map(id => id.trim().toLowerCase()).filter(Boolean));
  const known = new Set(operators.map(operator => operator.id));
  const unknown = [...requested].filter(id => !known.has(id));
  if (unknown.length) throw new Error('LIVE_ENABLED_OPERATORS contains unknown operator IDs: ' + unknown.join(', '));
  return operators.filter(operator => requested.has(operator.id) && !operator.off);
}

// Jurnal uchun xato tafsiloti: faqat kod/holat/bosqich (xabar matni, URL, cookie yozilmaydi)
function failureDetail(error) {
  if (!error || typeof error !== 'object') return null;
  const d = {};
  if (error.phase === 'meta' || error.phase === 'search') d.phase = error.phase;
  if (Number.isFinite(error.phaseMs)) d.phaseMs = error.phaseMs;
  if (Number.isInteger(error.status) && error.status >= 100 && error.status < 600) d.http = error.status;
  const code = error.code || (error.cause && error.cause.code) || (error.name === 'AbortError' ? 'ABORT' : '');
  if (code && /^[A-Z0-9_]{2,40}$/.test(String(code))) d.code = String(code);
  return Object.keys(d).length ? d : null;
}

function safeFailure(error) {
  if (error && (error.code === 'LIVE_QUEUE_FULL')) return { status: 'busy', error: 'busy' };
  // Operatorning soatlik so'rov limiti tugadi (server/live/budget.js) — operator so'ralmadi, eski natija saqlanadi
  if (error && error.code === 'LIVE_BUDGET') return { status: 'busy', error: 'throttled' };
  if (error && (error.name === 'AbortError' || error.code === 'ETIMEDOUT')) return { status: 'error', error: 'timeout' };
  if (error && error.code === 'LIVE_VERIFICATION_REQUIRED') return { status: 'error', error: 'verification_required' };
  if (error && /^LIVE_UNSAFE_/.test(error.code || '')) return { status: 'error', error: 'source_blocked' };
  // Operator sayti serverdan ochilmaydi (faqat O'zbekiston tarmog'i) — firma kengaytmasi kerak (server/live/samo.js UZ_ONLY)
  if (error && error.code === 'LIVE_SERVER_UNREACHABLE') return { status: 'error', error: 'needs_extension' };
  // Login kerak (qidiruv faqat kabinet orqali, kirish yo'q) va login rad etildi — alohida
  if (error && error.code === 'LIVE_AUTH_REQUIRED') return { status: 'error', error: 'auth_required' };
  if (error && /^LIVE_AUTH_/.test(error.code || '')) return { status: 'error', error: 'auth_failed' };
  // Operator javob berdi, lekin so'rovni rad etdi (xato xabari): "paket yo'q" emas
  if (error && (error.code === 'LIVE_SUPPLIER_REJECTED' || error.code === 'LIVE_RANGE_LIMIT')) return { status: 'error', error: 'rejected' };
  return { status: 'error', error: 'upstream_unavailable' };
}

function createLive({
  sendJson,
  clientIp = req => req.socket && req.socket.remoteAddress || 'unknown',
  operators = OPERATORS,
  searches = DEFAULT_SEARCHES,
  // operator kabinetiga kirish holati (parolsiz) — faqat ichki (agent ishchilari)
  authStatus = (id) => adapterOf(operators.find(op => op.id === id)).authStatus(id),
  now = Date.now,
  config,
  siteWaitMs = SITE_WAIT_MS,
  env = process.env,
  refreshMs = REFRESH_MS,
  activeMs = ACTIVE_MS,
  captchaCooldownMs = Math.max(60000, Number(env.LIVE_CAPTCHA_COOLDOWN_MS) || 20 * 60000),
  // SAMO operatorlariga soatlik so'rov limiti (server/live/budget.js); null — limitsiz (testlar)
  budget = null,
  // Oxirgi muvaffaqiyatli natijalar fayli (server/live/last-good.js); null — faqat xotirada
  lastGoodFile = null,
  // Bazadan berish: shu qidiruv bazada dbFreshMs dan yangi bo'lsa — operatorga so'rov yuborilmaydi (0 — o'chiq; server.js: 1 soat)
  dbFreshMs = 0,
  // Rejali yig'ish (bazani to'ldirish): { countries, nights, adults, centers, ... } yoki null (o'chiq)
  prefetch = null,
  // Operator × yo'nalish matritsasi (server/live/coverage.js); null — yuritilmaydi
  coverage = null,
  // Admin paneldan qo'shilgan operatorlar: () => [{ id, name, search, adapter, loginOnly, site }] (har chaqiruvda joriy ro'yxat)
  extraOperators = () => []
}) {
  const enabledOperators = filterEnabledOperators(operators, env);
  const allOperators = () => {
    const extra = (extraOperators() || []).filter(op => !enabledOperators.some(b => b.id === op.id));
    return enabledOperators.concat(extra);
  };
  // Sayt va Telegram bot (umumiy natijalar): login talab qiladigan operator faqat .env da login berilgan bo'lsa.
  // Tur firmaning o'z logini bilan ulangan operatorlar umumiy natijaga emas, faqat o'sha firmaga qo'shiladi (handle → ctx.agency).
  const publicOperators = () => allOperators().filter(op => !op.loginOnly || hasCredentials(op.id, env));
  const PUBLIC = { key: 'pub', ops: publicOperators };
  const captchaUntil = new Map();     // operator -> shu vaqtgacha so'rov yuborilmaydi (CAPTCHA so'ragan)
  // Ishlamayotgan sayt (ketma-ket DOWN_AFTER marta javob bermadi): DOWN_MS davomida kutilmaydi — butun qidiruv uni
  // 50 soniya kutib turmasin (2026-12-02: Malva sayti o'chiq, har qidiruv 40+ soniya yuklanardi). Keyin bitta urinish.
  const DOWN_AFTER = 3, DOWN_MS = 10 * 60000;
  const failRun = new Map();          // operator -> ketma-ket javobsizlar soni
  const downUntil = new Map();        // operator -> shu vaqtgacha "ishlamayapti" (so'rov yuborilmaydi)
  // Agent yo'li (firma kengaytmasi) uchun yumshoq tezlik chegarasi: operatorning limitiga yetmasdan oldin biroz dam —
  // CAPTCHA umuman chiqmasin. CAPTCHA'ni yechmaydi/aylanib o'tmaydi; faqat so'rovni kamaytiradi (server/live/agent-pace.js).
  const agentPace = createAgentPace({
    now,
    windowMs: Math.max(5000, Number(env.LIVE_AGENT_WINDOW_MS) || 60000),
    softMax: Math.max(1, Number(env.LIVE_AGENT_SOFT_MAX) || 18),
    minGapMs: Math.max(0, Number(env.LIVE_AGENT_MIN_GAP_MS) || 400),
    cooldownMs: Math.max(1000, Number(env.LIVE_AGENT_COOLDOWN_MS) || 20000)
  });
  if (budget) samo.setBudget(budget);
  // Natija shuncha vaqt yangi hisoblanadi: fon yangilash yoqiq bo'lsa — uning davri (5 daqiqa), aks holda 10 daqiqa
  const CACHE_MS = refreshMs ? Math.max(refreshMs, 60000) : CACHE_MS_NO_REFRESH;
  const settings = Object.assign(configFromEnv(), config || {});
  const cache = new Map();
  const health = {};
  const limiter = createConcurrencyLimiter({
    globalLimit: settings.globalConcurrency,
    perKeyLimit: settings.operatorConcurrency,
    maxQueue: settings.maxQueue
  });
  const rateLimiter = createRateLimiter({
    perClientLimit: settings.perClientRate,
    globalLimit: settings.globalRate,
    windowMs: 60000,
    maxClients: 10000,
    now
  });

  const ticketsOn = settings.tourTickets !== false && typeof searches.flights === 'function';
  const addDaysIso = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

  // Operatorning shu yo'nalish va tunlarga mos borish-qaytish chiptalari (xato bo'lsa — bo'sh ro'yxat, tur natijasi buzilmaydi)
  // Vaqt o'lchovi: timing = { queuedAt, startedAt } — operatorga birinchi so'rov navbatdan chiqqan payt (limits.js onStart)
  const startOf = (timing) => (timing ? { onStart: () => { if (!timing.startedAt) timing.startedAt = now(); } } : undefined);
  async function ticketsFor(operator, query, from, timing) {
    if (!ticketsOn) return [];
    try {
      const fq = {
        to: query.country, from: from || query.from || 'tas', date: query.date, ret: addDaysIso(query.date, query.nights),
        adults: query.adults, childAges: (query.childAges || []).slice(0, 3), cabin: 'eco', window: query.window || 0
      };
      const r = await limiter.run(operator.id, () => searches.flights(operator, fq), startOf(timing));
      return (r && r.offers) || [];
    } catch (error) { return []; }
  }
  // Har bir tur taklifiga: kirish kuni va tunlarga mos eng arzon chipta; mehmonxona ≈ paket − chipta (aqlga sig'sa)
  function withTickets(offers, tickets, nights) {
    if (!tickets.length) return offers;
    const best = {};
    tickets.forEach(t => {
      if (!t.back || t.back.date !== addDaysIso(t.date, nights) || !(t.price > 0)) return;
      if (!best[t.date] || t.price < best[t.date].price) best[t.date] = t;
    });
    return offers.map(o => {
      // Chipta jo'nash kuni bo'yicha: tunda uchadigan reysda kirish ertasi kuni, chipta esa reys kuni (depDate).
      // Paket tunlari so'ralganidan farq qilsa (tunlar oralig'i ±1..3) — boshqa tunning chiptasi ayirilmaydi
      const t = !o.gds && o.price > 0 && Number(o.nights) === Number(nights) && best[o.depDate || o.checkIn];
      if (!t) return o;
      const ticket = {
        price: t.price, airline: t.airline || '', no: t.no || '', dep: t.dep, arr: t.arr, fromCode: t.fromCode || '', toCode: t.toCode || '',
        back: { no: t.back.no || '', dep: t.back.dep, arr: t.back.arr }
      };
      const hotelPrice = o.price - t.price;
      return Object.assign({}, o, { ticket }, hotelPrice >= o.price * 0.1 ? { hotelPrice } : {});
    });
  }

  async function searchOperator(kind, operator, query, timing) {
    const st = startOf(timing);
    if (kind === 'tours') {
      const [tours, tickets] = await Promise.all([
        limiter.run(operator.id, () => searches.tours(operator, query), st),
        ticketsFor(operator, query, undefined, timing)
      ]);
      return { offers: withTickets(tours.offers, tickets, query.nights), note: tours.note, more: tours.more, next: tours.next, cityApplied: tours.cityApplied, incomplete: tours.incomplete, stoppedBy: tours.stoppedBy, stats: tours.stats };
    }
    if (kind === 'hotels') {
      const hotels = await limiter.run(operator.id, () => searches.hotels(operator, query), st);
      if (hotels.offers.length || typeof searches.tours !== 'function') return hotels;
      // "Faqat mehmonxona" yo'q — mehmonxona tur paket ichidan (Toshkentdan): chipta ma'lum bo'lsa paket − chipta,
      // aks holda paket narxi "aviareys bilan" belgisi bilan (bo'linma o'ylab topilmaydi)
      // Kalit tartibi sayt tur so'rovi bilan bir xil (parseLiveQuery): Toshkentdan shu tur qidiruvi keshda yoki ketayotgan bo'lsa —
      // o'sha natija olinadi, operatorga ikkinchi marta (5–6 sahifa) so'rov yuborilmaydi
      const tq = { country: query.country, date: query.date, nights: query.nights, adults: query.adults, childAges: query.childAges, from: 'tas', window: query.window || 0 };
      // Firma kabineti bilan qidirilayotgan operator umumiy keshdan olmaydi (u yerda boshqa — ochiq narxlar)
      const shared = !operator.authKey && cache.get(cacheKey(PUBLIC, 'tours', tq));
      const fromShared = shared && (shared.data ? Promise.resolve(shared.data) : shared.promise.catch(() => null)).then(d => {
        const st = d && d.operators.find(s => s.id === operator.id);
        return st && st.status !== 'error' && st.status !== 'busy' ? { offers: d.offers.filter(o => o.opId === operator.id) } : null;
      });
      const [tours, tickets] = await Promise.all([
        (fromShared || Promise.resolve(null)).then(hit => hit || limiter.run(operator.id, () => searches.tours(operator, tq), st)).catch(() => ({ offers: [] })),
        ticketsFor(operator, tq, 'tas', timing)
      ]);
      const derived = withTickets(tours.offers || [], tickets, query.nights).map(o => {
        const base = { packagePrice: o.price, fromTour: true, seats: 'ok', ticket: undefined, hotelPrice: undefined, dep: undefined, depDate: undefined };
        return o.hotelPrice > 0
          ? Object.assign({}, o, base, { price: Math.round(o.hotelPrice) })
          : Object.assign({}, o, base, { withFlight: true });
      });
      return { offers: derived, note: derived.length ? '' : hotels.note };
    }
    return limiter.run(operator.id, () => searches[kind](operator, query), st);
  }

  // ---------- Oxirgi muvaffaqiyatli natija (operator bloklaganda / javob bermaganda ko'rsatish uchun) ----------
  // Kalit: tur + operator (firma kabineti bo'lsa — uning kaliti) + aniq so'rov. STALE_MAX_MS (24 soat) ichida saqlanadi.
  // Operator CAPTCHA so'rasa, vaqti tugasa yoki limit tugasa — shu paketlar "stale" belgisi va olingan vaqti bilan beriladi
  // (sayt: "Oxirgi ma'lumot (14:20) — operator hozir javob bermayapti"). Narx/joy o'zgargan bo'lishi mumkin — bron paytida tekshiriladi.
  const STALE_MAX_MS = Math.max(10 * 60000, Number(env.LIVE_STALE_MAX_MS) || 24 * 3600000);
  // lastGoodFile berilsa (server.js: data/live-last-good.db) — qayta ishga tushganda ham saqlanadi
  const lastGood = createLastGood({ file: lastGoodFile, maxAgeMs: STALE_MAX_MS, now });
  // Bitta operatorni 1-sahifadan qayta tekshirish (op + page=1) — oddiy qidiruv bilan bir xil natija: kalit ham bir xil
  // (keyingi oddiy qidiruv shu operator uchun bazadan oladi, operatorga ikkinchi marta bormaydi)
  const baseQuery = (query) => {
    if (!query || !query.op || Number(query.page) !== 1) return query;
    const q = Object.assign({}, query);
    delete q.op; delete q.page;
    return q;
  };
  const goodKey = (kind, operator, query) => kind + '|' + (operator.authKey || operator.id) + '|' + JSON.stringify(baseQuery(query));
  const STALE_ON = new Set(['verification_required', 'timeout', 'queue_timeout', 'site_down', 'throttled', 'busy', 'upstream_unavailable', 'source_blocked']);
  // 2026-12-12: operator hozir javob bermasa (xato, CAPTCHA, vaqt tugadi) — eski saqlangan paketlarni ko'rsatish SUKUT BO'YICHA
  // O'CHIQ. Oldin eski narx "hozirgi" kabi chiqib, bron paytida chalkashlik berardi. Endi operatorning haqiqiy holati
  // ("javob bermadi") ko'rsatiladi. Kerak bo'lsa: LIVE_STALE_FALLBACK=1. (Natija baribir bazaga saqlanadi — bron oldidan
  // jonli tekshiruv va "aged" kesh uchun.)
  const STALE_FALLBACK = env.LIVE_STALE_FALLBACK === '1';

  // fresh: true — bazaga qaramay operatorning o'zidan (rejali yig'ish)
  // explicit: foydalanuvchi "Qidirish"ni bosgan (fresh=1) — bazadagi natija faqat EXPLICIT_DB_MS dan yangi bo'lsa "yangi" deb beriladi;
  // undan eskisi "aged" (eski deb belgilanadi, yangisi fonda olinadi, sayt ~65 s da qayta so'raydi).
  // 2026-12-10: "45 daqiqa oldin olingan" natija yangi qidiruvda yangi deb chiqardi (dbFreshMs = 1 soat).
  async function runOperator(kind, operator, query, { fresh = false, timing, explicit = false } = {}) {
    if (!fresh) {
      const hit = fromDb(kind, operator, query, explicit ? Math.min(dbFreshMs, EXPLICIT_DB_MS) : dbFreshMs);
      if (hit) return hit;
      // Bazada bor, lekin eskirgan (1–6 soat): darhol beriladi, yangisi fonda olinadi (keyingi so'rovda yangi natija).
      // Foydalanuvchi 10–40 soniya kutmaydi; operatorga so'rov soni o'zgarmaydi (baribir so'ralardi). Saytda "olindi HH:MM" — eski vaqt.
      const aged = fromDb(kind, operator, query, SWR_MAX_MS);
      if (aged) {
        refreshInBackground(kind, operator, query);
        return Object.assign(aged, { aged: true });
      }
    }
    // Bir xil qidiruv shu operatorga ketayotgan bo'lsa — o'sha natija kutiladi, ikkinchi so'rov yuborilmaydi
    // (sayt sekin operatorni alohida so'raganda yoki ikki foydalanuvchi bir vaqtda qidirganda)
    const k = goodKey(kind, operator, query);
    const running = inflight.get(k);
    if (running) {
      if (timing) running.then(() => { if (!timing.startedAt) timing.startedAt = now(); }, () => {});
      return running;
    }
    const p = runOperatorFresh(kind, operator, query, timing).then(result => withStale(kind, operator, query, result))
      .finally(() => inflight.delete(k));
    inflight.set(k, p);
    return p;
  }
  const inflight = new Map();
  const SWR_MAX_MS = Math.max(dbFreshMs, Number(env.LIVE_SWR_MAX_MS) || 6 * 3600000);
  const EXPLICIT_DB_MS = Math.max(0, Number(env.LIVE_EXPLICIT_DB_MS) || 10 * 60000);
  const bgRefresh = new Set();        // fonda yangilanayotgan qidiruvlar (bir xil so'rov ikki marta ketmasin)
  function refreshInBackground(kind, operator, query) {
    const k = goodKey(kind, operator, query);
    if (bgRefresh.has(k) || bgRefresh.size > 50) return;
    bgRefresh.add(k);
    runBackground(() => runOperatorFresh(kind, operator, query))
      .then(result => withStale(kind, operator, query, result))
      .catch(() => {})
      .finally(() => bgRefresh.delete(k));
  }
  // Bazadan berish: aynan shu qidiruv dbFreshMs ichida olingan bo'lsa — operatorga so'rov ketmaydi.
  // Sayt, Telegram bot, agentlar va fon yangilanishi bir xil natijani oladi; operator soatiga kam so'rov ko'radi.
  function fromDb(kind, operator, query, maxAge = dbFreshMs) {
    if (!dbFreshMs) return null;
    const g = lastGood.get(goodKey(kind, operator, query));
    if (!currentGen(g) || now() - g.at > maxAge) return null;
    // Xato/vaqt tufayli chala qolgan natija (operator sahifalarning bir qismini bermagan) — 10 daqiqadan keyin yangi emas:
    // keyingi qidiruvda operator qayta so'raladi (2026-12-06 audit: chala natija soatlab "tayyor" deb berilardi)
    if (g.incomplete && now() - g.at > INCOMPLETE_FRESH_MS) return null;
    const offers = g.offers || [];
    const result = { id: operator.id, status: g.status || (offers.length ? 'ok' : 'empty'), count: offers.length, ms: 0, offers, dbAt: g.at };
    if (g.more && g.next > 1) Object.assign(result, { more: true, next: g.next });
    if (g.cityApplied) result.cityApplied = true;
    return result;
  }
  // "Yaqin" kalit: sanasiz (va sahifasiz) — shu operator, davlat, tunlar, mehmonlar, shahar/mehmonxona bir xil
  const nearKey = (kind, operator, query) => {
    if (!query || !/^\d{4}-\d{2}-\d{2}$/.test(String(query.date || ''))) return null;
    const q = Object.assign({}, query);
    delete q.date; delete q.dateTo; delete q.window; delete q.page; delete q.op;
    return kind + '|' + (operator.authKey || operator.id) + '|' + JSON.stringify(q);
  };
  const isoShift = (iso, days) => new Date(Date.parse(iso + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
  // Aynan shu qidiruv saqlanmagan bo'lsa — boshqa sanalar uchun olingan paketlardan shu oynaga (sana ±window) tushadiganlari
  function nearbyGood(nk, query) {
    if (Number(query.page) > 1) return null;
    const w = Math.max(0, Math.min(7, Number(query.window) || 0));
    const lo = isoShift(query.date, -w);
    const hi = query.dateTo && query.dateTo > isoShift(query.date, w) ? query.dateTo : isoShift(query.date, w);
    const seen = new Set();
    const offers = [];
    let at = Infinity, cityApplied = false;
    lastGood.near(nk).forEach(entry => {
      let used = false;
      (entry.offers || []).forEach(o => {
        // Jo'nash sanasi (bo'lmasa mehmonxonaga kirish) bo'yicha — oraliq qidiruvi ham jo'nash bo'yicha
        const day = o && (o.depDate || o.checkIn);
        if (!day || day < lo || day > hi) return;
        const id = [o.hotel, o.checkIn, o.nights, o.hotelNights, o.room, o.meal, o.tour, o.tariff, o.offerId, o.depDate, o.dep, o.price].join('|');
        if (seen.has(id)) return;
        seen.add(id); offers.push(o); used = true;
      });
      if (used) { at = Math.min(at, entry.at); cityApplied = cityApplied || !!entry.cityApplied; }
    });
    if (!offers.length) return null;
    offers.sort(byPrice);
    return { at, offers: offers.slice(0, PER_OP), cityApplied };
  }

  function withStale(kind, operator, query, result) {
    const k = goodKey(kind, operator, query);
    const nk = nearKey(kind, operator, query);
    if (result.status !== 'error' && result.status !== 'busy') {
      // Bo'sh javob ham saqlanadi ("bu davlatga sotmaydi", "shu kunlarga yo'q") — bazadan berishda operator qayta so'ralmasin
      lastGood.set(k, { at: now(), v: DATA_V, status: result.status, offers: result.offers, more: result.more, next: result.next, cityApplied: result.cityApplied,
        incomplete: !!result.incomplete }, nk);
      return result;
    }
    // Eski-natija ko'rsatish o'chiq (sukut): operator javob bermasa — xato holati qaytadi, eski paket qo'yilmaydi
    if (!STALE_FALLBACK) return result;
    if (!STALE_ON.has(result.error)) return result;
    let g = lastGood.get(k);
    if (!g || !(g.offers || []).length) g = nk ? nearbyGood(nk, query) : null;
    if (!g) return result;
    return Object.assign({}, result, {
      status: 'ok', stale: true, staleAt: g.at, count: g.offers.length,
      offers: g.offers.map(o => Object.assign({}, o, { stale: true })), cityApplied: g.cityApplied
    });
  }

  const pauseFor = (id) => (budget && budget.pauseMs ? budget.pauseMs(id, captchaCooldownMs) : captchaCooldownMs);

  function noAnswer(dk) {
    const n = (failRun.get(dk) || 0) + 1;
    failRun.set(dk, n);
    if (n >= DOWN_AFTER) {
      downUntil.set(dk, now() + DOWN_MS);
      if (budget && budget.setDown && dk.indexOf(':') < 0) budget.setDown(dk, now() + DOWN_MS);   // umumiy operator — faylga ham
    }
  }

  // Bitta operator: natija yoki xavfsiz xato holati (istisno otilmaydi)
  // timing (ixtiyoriy) — chaqiruvchi o'lchovni ko'radi: queuedAt, startedAt (searchAll'dagi vaqt chegarasi uni o'qiydi)
  async function runOperatorFresh(kind, operator, query, timing = {}) {
    const started = now();
    if (!timing.queuedAt) timing.queuedAt = started;
    // queueMs — navbatda kutgan; opMs — operatorning o'zini kutgan; sent — operatorga so'rov umuman yuborildimi
    const timed = (r) => {
      const end = now();
      Object.assign(r, {
        queueMs: (timing.startedAt || end) - timing.queuedAt,
        opMs: timing.startedAt ? end - timing.startedAt : 0,
        sent: !!timing.startedAt
      });
      // Operator × yo'nalish matritsasi: faqat turlar, faqat 1-sahifa qidiruvi ("yana yuklash" emas)
      if (coverage && kind === 'tours' && !(Number(query.page) > 1)) coverage.record(query.country, r);
      return r;
    };
    let result;
    // Operator ruxsati kerak (masalan Aqua yangi platformaga ko'chgan, ochiq qidiruv yo'q): so'rov yuborilmaydi, sababi aniq
    if (operator.needsAuthorization) {
      return timed({ id: operator.id, status: 'error', error: 'authorization_required', paused: 'authorization', count: 0, ms: 0, offers: [],
        detail: { code: String(operator.needsAuthorization) } });
    }
    // Operator "robot emasman" (CAPTCHA) so'ragan: SAMO buni bitta IP'dan so'rov ko'payganda yoqadi. Har qidiruvda yana so'rash
    // IP'ni "robot" holatida ushlab turadi — shuning uchun CAPTCHA_COOLDOWN_MS davomida bu operatorga so'rov yuborilmaydi
    // (CAPTCHA chetlab o'tilmaydi; muddat tugagach oddiy qidiruv qayta sinaladi).
    // Pauza: shu jarayondagi CAPTCHA yoki (qayta ishga tushgandan keyin) limit faylidagi oxirgi CAPTCHA vaqtidan
    // Pauza uzunligi: ketma-ket CAPTCHA'larda 2 baravar oshadi (budget.pauseMs), javob kelsa — yana captchaCooldownMs
    const lastCap = budget && budget.lastCaptchaOf ? budget.lastCaptchaOf(operator.id) : 0;
    const cooledUntil = Math.max(captchaUntil.get(operator.id) || 0, lastCap ? lastCap + pauseFor(operator.id) : 0);
    if (cooledUntil > now()) {
      // CAPTCHA pauzasi: operatorga so'rov YUBORILMADI (qayta urinish yo'q) — xodim operator saytida o'zi tekshiradi
      return timed({ id: operator.id, status: 'error', error: 'verification_required', paused: 'captcha', count: 0, ms: 0, offers: [], retryAt: cooledUntil });
    }
    const dk = operator.authKey || operator.id;
    // O'chiq sayt: shu jarayondagi holat yoki (qayta ishga tushgandan keyin) limit faylidagi holat
    const downAt = Math.max(downUntil.get(dk) || 0, !operator.authKey && budget && budget.downOf ? budget.downOf(operator.id) : 0);
    if (downAt > now()) {
      // Sayt ketma-ket javob bermagan — pauza: bu safar so'rov yuborilmadi ("vaqt tugadi" emas)
      return timed({ id: operator.id, status: 'error', error: 'site_down', paused: 'down', count: 0, ms: 0, offers: [], retryAt: downAt });
    }
    // Agent yo'li (firma brauzeri): operatorning limitiga yaqinlashganda biroz dam — CAPTCHA chiqishining oldini olish.
    // So'rov YUBORILMAYDI (xato emas, "limitga yaqin — biroz dam"). Xodim operatorга kirib tursa, dam tugagach davom etadi.
    if (operator.transport) {
      const pk = (operator.agencyId || '') + ':' + operator.id;
      const g = agentPace.gate(pk);
      if (!g.ok) return timed({ id: operator.id, status: 'error', error: 'rate_limited', paused: 'limit', count: 0, ms: 0, offers: [], retryAt: g.retryAt });
      agentPace.record(pk);
    }
    try {
      const response = await searchOperator(kind, operator, query, timing);
      // Bron qilib bo'lmaydi: narx yo'q, sotuv yopiq yoki reysda joy yo'q (narx va joy alohida — ikkalasi ham saqlanadi)
      const notBookable = offer => !(offer.price > 0) || offer.avail === 'stop' || offer.seats === 'none';
      const offers = response.offers
        .sort((a, b) => Number(notBookable(a)) - Number(notBookable(b)) || byPrice(a, b))
        .slice(0, PER_OP);
      result = {
        id: operator.id,
        status: offers.length ? 'ok' : (response.note || 'empty'),
        count: offers.length,
        ms: now() - started,
        offers
      };
      // Operatorda shu kun bo'yicha yana paketlar bor (narx bo'yicha keyingi sahifalar): sayt "Operatordan yana yuklash"
      if (response.more && response.next > 1) Object.assign(result, { more: true, next: response.next });
      // Operator shaharni o'zi filtrladi (SAMO TOWNS, Pegas hudud, Asialuxe shahar) — agent nom bo'yicha qayta saralamaydi
      if (response.cityApplied) result.cityApplied = true;
      if (response.incomplete) result.incomplete = true;
      // Keyingi sahifalar nega olinmadi (verification_required, timeout, ...). Keyingi sahifada CAPTCHA — 1-sahifadagidek
      // pauza: operatorga yana so'rov yuborilmaydi (bor paketlar beriladi, xodim operator saytida qo'lda tekshiradi)
      if (response.incomplete && response.stoppedBy) result.stoppedBy = response.stoppedBy;
      if (response.stoppedBy === 'verification_required') captchaUntil.set(operator.id, now() + pauseFor(operator.id));
      // Hisob (funnel): sahifalar, operator qaytargan, o'qilgan, filtrdan o'tgan; PER_OP chegarasi bilan kesilgani — alohida
      if (response.stats) {
        result.stats = Object.assign({}, response.stats, { returned: offers.length });
        if (response.offers.length > offers.length) result.stats.cut = response.offers.length - offers.length;
      }
      if (response.offers.length > offers.length) result.incomplete = true;    // chegaraga yetdi — "Qisman natija"
      if (budget && budget.onSuccess) budget.onSuccess(operator.id);
      failRun.delete(dk); downUntil.delete(dk);
      if (!operator.authKey && budget && budget.downOf && budget.downOf(operator.id)) budget.setDown(operator.id, 0);
    } catch (error) {
      const failure = safeFailure(error);
      if (failure.error === 'verification_required') captchaUntil.set(operator.id, now() + pauseFor(operator.id));
      // Faqat operatorning o'zi javob bermasa hisoblanadi (har ulagichning o'z vaqt chegarasi bor); navbatda kutish hisoblanmaydi
      if (failure.error === 'timeout' || failure.error === 'upstream_unavailable' || failure.error === 'needs_extension') noAnswer(dk);
      result = { id: operator.id, ...failure, count: 0, ms: now() - started, offers: [] };
      // Aniq sabab (faqat kodlar, xabar matni/URL yo'q): qaysi bosqichda (meta — sahifa/ro'yxatlar, search — narx sahifalari),
      // operator HTTP holati va xato kodi (ECONNRESET, UND_ERR_SOCKET ...)
      const detail = failureDetail(error);
      if (detail) result.detail = detail;
    }
    if (!operator.authKey) health[result.id] = { status: result.status, count: result.count, at: now() };
    return timed(result);
  }

  // ops — shu qidiruvdagi operatorlar (umumiy ro'yxat yoki bitta firmaning o'z kabinetlari)
  // Sayt (opts.progressive): FIRST_WAIT_MS dan keyin kamida bitta operator javob bergan bo'lsa — tayyor natijalar darhol
  // qaytariladi, qolganlari "pending" (javob kutilmoqda). Ular tugagach shu natija (kesh) va jurnal yangilanadi; sayt ularni
  // alohida (op=…, page=1) so'raydi — operatorga ikkinchi so'rov ketmaydi (runOperator: ketayotgan qidiruvga qo'shiladi).
  // Sekin operator (Asialuxe, Pegas — 1–3 daqiqa) boshqalarning tayyor natijasini ushlab turmaydi. Bot va agentlar to'liq
  // natijani kutadi (data.settled).
  const FIRST_WAIT_MS = Math.max(3000, Number(env.LIVE_FIRST_WAIT_MS) || 20000);
  // opts.explicit — foydalanuvchi "Qidirish"ni bosgan (fresh=1): bazadagi natija qisqa muddat yangi hisoblanadi (runOperator)
  async function searchAll(kind, query, ops, scope, opts = {}) {
    const explicit = !!opts.explicit;
    // Sekin operator butun javobni ushlab turmasin: siteWaitMs dan keyin u "timeout" deb belgilanadi
    const capped = (operator) => {
      let timer;
      const timing = { queuedAt: now() };
      // Kengaytma (transport) operatori uchun uzunroq kutamiz — uxlagan SW uyg'onguncha
      const opWait = operator.transport ? Math.max(siteWaitMs, AGENT_WAIT_MS) : siteWaitMs;
      const late = new Promise(resolve => { timer = setTimeout(() => {
        // Bu yerda "sayt o'chiq" deb hisoblanmaydi: operator navbatda turgan bo'lishi mumkin (bir vaqtda ko'p davlat qidirilsa).
        // (2026-12-03: shu sabab sog'lom Asialuxe 10 daqiqaga o'chib, sahifada 0 ta paket chiqardi.)
        // Navbatdan chiqmagan bo'lsa — "navbatda vaqt tugadi" (operator so'ralmagan); chiqqan bo'lsa — operator javobini kutib bo'lmadi
        const t = now();
        const queued = !timing.startedAt;
        // Navbatda qolgan (operator so'ralmagan) — matritsada navbat muammosi sifatida (operator javobi keyin o'zi yoziladi)
        if (queued && coverage && kind === 'tours' && !(Number(query.page) > 1)) {
          coverage.record(query.country, { id: operator.id, status: 'error', error: 'queue_timeout', count: 0, sent: false });
        }
        resolve(withStale(kind, operator, query, { id: operator.id, status: 'error', error: queued ? 'queue_timeout' : 'timeout', count: 0, ms: opWait, offers: [],
          queueMs: (timing.startedAt || t) - timing.queuedAt, opMs: queued ? 0 : t - timing.startedAt, sent: !queued }));
      }, opWait); });
      // Ulagan (transport) operator — har qidiruvda JONLI: bazani (eski paketni) o'tkazib yuboramiz, kengaytma orqali olinadi.
      // Agent jonli ololmasa (login/tab yopiq/vaqt tugadi) — STALE_FALLBACK o'chiq bo'lgani uchun eski paket emas, haqiqiy holat chiqadi.
      const opFresh = operator.transport ? (AGENT_FRESH || explicit) : false;
      return Promise.race([runOperator(kind, operator, query, { timing, explicit, fresh: opFresh }), late]).finally(() => clearTimeout(timer));
    };
    // query.op — faqat shu operator (sayt: "Operatordan yana yuklash", query.page dan boshlab)
    const list = query.op ? ops.filter(op => op.id === query.op) : ops;
    const searchId = newSearchId();
    const started = now();
    const results = new Array(list.length).fill(null);
    let finished = 0;
    const all = Promise.all(list.map((op, i) => capped(op).then(r => { results[i] = r; finished++; return r; })));
    const pendingOf = (op) => ({ id: op.id, status: 'pending', count: 0, ms: now() - started, offers: [] });
    // Shu lahzagacha kelgan natijalar (searchWithin): javob berib bo'lgan operatorlar + qolganlari "pending"
    if (opts.live) {
      opts.live.snapshot = () => {
        const cur = results.map((r, i) => r || pendingOf(list[i]));
        return { searchId, offers: [].concat(...cur.map(r => r.offers)), operators: cur.map(({ detail, offers, ...rest }) => opView(rest)), at: now() };
      };
    }
    if (opts.progressive && list.length > 1) {
      await new Promise(resolve => {
        let timer = null;
        const tick = () => { if (finished > 0) resolve(); else timer = setTimeout(tick, 1000); };
        timer = setTimeout(tick, FIRST_WAIT_MS);
        all.then(() => { clearTimeout(timer); resolve(); }, () => { clearTimeout(timer); resolve(); });
      });
    } else await all;
    const scopeKey = !scope || scope.key === 'pub' ? 'pub' : 'agency';
    const logged = results.map((r, i) => opView(r || pendingOf(list[i])));
    // Sayt javobida xato tafsiloti (bosqich, HTTP holati, kod) yo'q — faqat jurnal va owner panelda
    const publicView = ({ detail, ...rest }) => rest;
    const operators = logged.map(publicView);
    const data = {
      searchId,
      // aged — biror operator natijasi eskirgan bazadan (yangisi fonda olinmoqda): kesh tezroq (1 daqiqada) yangilanadi
      aged: results.some(r => r && r.aged) || undefined,
      offers: [].concat(...results.filter(Boolean).map(result => result.offers)),
      // incomplete — operator sahifalarining bir qismi kelmadi (vaqt/xato): sayt buni "hammasi" deb ko'rsatmaydi
      operators,
      at: now()
    };
    const entry = { id: searchId, at: started, ms: now() - started, kind, scope: scopeKey, sent: sentOf(kind, query), operators: logged };
    logSearch(entry);
    if (results.some(r => !r)) {
      // Kutilayotganlar tugagach: shu natija (kesh yozuvi ham) va jurnal yozuvi to'ldiriladi
      const settled = all.then(() => {
        results.forEach(r => {
          const at = data.operators.findIndex(o => o.id === r.id);
          if (at < 0 || data.operators[at].status !== 'pending') return;
          data.operators[at] = publicView(opView(r));
          data.offers = data.offers.concat(r.offers);
          const li = entry.operators.findIndex(o => o.id === r.id);
          if (li >= 0) entry.operators[li] = Object.assign({ outcome: outcomeOf(r), source: r.stale ? 'stale' : r.dbAt ? 'db' : 'operator' }, opView(r));
        });
        if (results.some(r => r.aged)) data.aged = true;
        entry.ms = now() - started;
        return data;
      }, () => data);
      Object.defineProperty(data, 'settled', { value: settled, enumerable: false });
    }
    return data;
  }

  // ---------- Qidiruv jurnali (Owner/admin panel): har qidiruvga ID, har operator bo'yicha holat va hisob ----------
  // Faqat qidiruv mezonlari va sonlar: login, parol, cookie, mijoz ma'lumoti yozilmaydi. Xotirada oxirgi SEARCH_LOG_MAX ta.
  const SEARCH_LOG_MAX = 200;
  const searchLogList = [];
  const newSearchId = () => require('crypto').randomBytes(6).toString('hex');
  const sentOf = (kind, q) => {
    const s = { kind, country: q.country || q.to, from: q.from || null, date: q.date, nights: q.nights || null, adults: q.adults,
      children: (q.childAges || []).length };
    if (q.dateTo) s.dateTo = q.dateTo;
    if (q.city) s.city = q.city;
    if (q.hotel) s.hotel = q.hotel;
    if (q.op) { s.op = q.op; s.page = q.page; }
    return s;
  };
  // Holat — aniq nom: ok | stale (eski natija) | empty (operator muvaffaqiyatli javob berdi, paket yo'q) | no_route (yo'nalish
  // moslanmagan: no_country/no_departure/no_city/no_hotel) | timeout | no_answer | auth (login kerak / rad etildi) |
  // manual (CAPTCHA — qo'lda tekshirish) | rejected | busy. partial — alohida belgi.
  const NO_ROUTE = new Set(['no_country', 'no_departure', 'no_city', 'no_hotel', 'no_page', 'no_mapping']);
  // Jurnal/sayt/test uchun operator holati (offers'siz): vaqtlar — navbatda (queueMs) va operatorni (opMs) kutish alohida
  const opView = ({ id, status, count, ms, error, detail, more, next, cityApplied, stale, staleAt, dbAt, incomplete, stoppedBy, stats, queueMs, opMs, sent, paused }) =>
    ({ id, status, count, ms, error, detail, more, next, cityApplied, stale, staleAt, dbAt, incomplete: !!incomplete, stoppedBy, stats, queueMs, opMs, sent, paused });
  function outcomeOf(s) {
    if (s.status === 'pending') return 'pending';          // sayt tayyor natijalarni oldin oldi, bu operator javobi kutilmoqda
    if (s.status === 'ok') return s.stale ? 'stale' : s.count > 0 ? 'ok' : 'empty';
    if (NO_ROUTE.has(s.status)) return 'no_route';
    if (s.status === 'empty' || s.status === 'closed') return 'empty';
    // Navbatda vaqt tugadi: operatorga so'rov hali yuborilmagan edi (boshqa operatorlar band) — operator aybi emas
    if (s.error === 'queue_timeout') return 'queue_timeout';
    // Sayt ketma-ket javob bermagani uchun pauzada: bu safar so'ralmadi
    if (s.error === 'site_down') return 'down';
    if (s.error === 'timeout') return 'timeout';
    if (s.error === 'verification_required') return 'manual';
    if (s.error === 'auth_failed' || s.error === 'auth_required' || s.error === 'authorization_required') return 'auth';
    if (s.error === 'rejected') return 'rejected';
    // Manba bloklandi: operator sayti boshqa manzilga/tizimga yo'naltiradi (2026-12-10: Aqua SAMO'dan ko'chdi) — "javob bermadi" emas
    if (s.error === 'source_blocked') return 'blocked';
    if (s.error === 'needs_extension') return 'ext';
    if (s.error === 'busy' || s.error === 'throttled') return 'busy';
    return 'no_answer';
  }
  function logSearch(entry) {
    entry.operators = entry.operators.map(s => Object.assign({ outcome: outcomeOf(s), source: s.stale ? 'stale' : s.dbAt ? 'db' : 'operator' }, s));
    searchLogList.push(entry);
    if (searchLogList.length > SEARCH_LOG_MAX) searchLogList.shift();
  }
  function searchLog({ limit = 50, id } = {}) {
    const list = id ? searchLogList.filter(e => e.id === id) : searchLogList.slice(-Math.max(1, Math.min(SEARCH_LOG_MAX, limit)));
    return list.slice().reverse();
  }

  function rateLimited(req, res) {
    const retryAfter = rateLimiter.check(String(clientIp(req) || 'unknown'));
    if (!retryAfter) return false;
    res.setHeader('Retry-After', String(retryAfter));
    sendJson(res, 429, { error: 'rate_limited', retryAfter });
    return true;
  }

  // Saytga operator nomi va sayti (admin qo'shgan operatorlar brauzerdagi ro'yxatda yo'q — sayt shundan tanib oladi)
  const catalogView = (op, own) => ({
    id: op.id, name: op.name || op.id, site: op.site || (op.search ? new URL(op.search).origin + '/' : ''),
    sys: op.adapter || 'samo', own: !!own
  });
  // Tur firmaning o'z kabinetlari bilan qidiruv doirasi: kalitda firma va ulanishlar imzosi (login almashsa — yangi kesh)
  const agencyScope = (agency) => (agency && typeof agency.ops === 'function' && agency.ops().length
    ? { key: 'a:' + agency.id + ':' + (agency.sig || ''), ops: agency.ops }
    : null);

  // ctx.agency = { id, sig, ops: () => [operator + creds + authKey] } — kirgan tur firma (server.js, server/operators.js)
  async function handle(req, res, pathname, url, ctx) {
    const isStatus = pathname === '/api/live/status';
    const kind = ROUTES[pathname];
    if (!isStatus && !kind) return sendJson(res, 404, { error: 'not_found' });
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return sendJson(res, 405, { error: 'method_not_allowed' });
    }
    if (rateLimited(req, res)) return;
    const own = agencyScope(ctx && ctx.agency);

    if (isStatus) {
      const ownOps = own ? own.ops() : [];
      const ownIds = new Set(ownOps.map(op => op.id));
      // Faqat-kengaytma rejimida ochiq (public) operatorlar ro'yxatda ko'rsatilmaydi (ular qidirilmaydi)
      const pubOps = AGENT_ONLY ? [] : publicOperators().filter(op => !ownIds.has(op.id));
      return sendJson(res, 200, {
        kinds: Object.keys(searches),
        // Faqat ro'yxat (texnik holat — har operatorning oxirgi urinishi turli sana/yo'nalishdagi qidiruvlardan bo'lishi mumkin va
        // chalg'itadi; u faqat owner panelda). Har qidiruvning o'z holati qidiruv javobining operators ro'yxatida keladi.
        operators: pubOps.map(operator => ({ id: operator.id }))
          .concat(ownOps.map(op => ({ id: op.id, own: true }))),
        catalog: pubOps.map(op => catalogView(op, false))
          .concat(ownOps.map(op => catalogView(op, true)))
      });
    }

    const query = parseLiveQuery(kind, url, { countries: samo.COUNTRY_RU, now });
    if (!query) return sendJson(res, 400, { error: 'bad_request' });

    const forceFresh = url.searchParams.get('fresh') === '1';
    const ownFresh = forceFresh || AGENT_FRESH;   // ulagan operatorlar har qidiruvda jonli (keshsiz) olinadi

    // Faqat-kengaytma rejimi: server (ochiq/public) umuman qidirilmaydi; firma operatorlari har safar jonli olinadi
    if (AGENT_ONLY) {
      if (!own) return sendJson(res, 200, { searchId: '', offers: [], operators: [], at: now(), cached: false, age: 0, agentOnly: true });
      const mineOnly = await cachedSearch(kind, query, true, own, { progressive: true });
      const d = mineOnly.data;
      return sendJson(res, 200, { searchId: d.searchId, offers: d.offers,
        operators: d.operators.map(s => Object.assign({}, s, { own: true })), at: d.at, aged: d.aged,
        cached: false, age: Math.max(0, now() - d.at), agentOnly: true });
    }

    const [pub, mine] = await Promise.all([
      cachedSearch(kind, query, forceFresh, PUBLIC, { progressive: true }),
      own ? cachedSearch(kind, query, ownFresh, own, { progressive: true }) : null
    ]);
    const data = mine ? mergeOwn(pub, mine) : pub.data;
    const entry = mine ? { fromCache: pub.entry.fromCache && mine.entry.fromCache } : pub.entry;
    // age — natija operatorlardan necha ms oldin olingan (brauzer soati server soatidan farq qilsa ham to'g'ri hisoblash uchun)
    return sendJson(res, 200, Object.assign({ cached: !!entry.fromCache && now() - data.at > 1000, age: Math.max(0, now() - data.at) }, data));
  }

  // Firma o'z logini bilan ulagan operator: umumiy (ochiq) natijasi o'rniga firmaning kabinet natijasi
  function mergeOwn(pub, mine) {
    const ownIds = new Set(mine.entry.ops.map(op => op.id));
    return {
      searchId: [pub.data.searchId, mine.data.searchId].filter(Boolean).join('+'),
      offers: pub.data.offers.filter(o => !ownIds.has(o.opId)).concat(mine.data.offers),
      operators: pub.data.operators.filter(s => !ownIds.has(s.id)).concat(mine.data.operators.map(s => Object.assign({}, s, { own: true }))),
      at: Math.min(pub.data.at, mine.data.at),
      aged: pub.data.aged || mine.data.aged || undefined     // sayt ~1 daqiqada qayta so'raydi (fondagi yangi natija)
    };
  }

  const cacheKey = (scope, kind, query) => scope.key + '|' + kind + JSON.stringify(query);
  // Kesh orqali qidiruv (sayt va Telegram bot uchun umumiy: bir xil so'rov operatorlarga ikki marta yuborilmaydi).
  // scope: PUBLIC (hamma uchun) yoki bitta firmaning o'z kabinetlari — ularning natijasi boshqa firmaga berilmaydi.
  // opts.progressive — sayt: sekin operatorlar "pending" bo'lib qolishi mumkin. Boshqa chaqiruvchilar to'liq natijani kutadi.
  async function cachedSearch(kind, query, forceFresh = false, scope = PUBLIC, opts = {}) {
    const full = (d) => (!opts.progressive && d && d.settled ? d.settled : d);
    const key = cacheKey(scope, kind, query);
    const startSearch = () => {
      const ops = scope.ops();
      const live = {};
      const promise = searchAll(kind, query, ops, scope, { progressive: !!opts.progressive, explicit: forceFresh, live });
      return { ops, promise, live };
    };
    let entry = cache.get(key);
    if (forceFresh) {
      if (entry && entry.freshPromise) {
        entry.usedAt = now();
        return { entry, data: await full(await entry.freshPromise) };
      }
      const s = startSearch();
      entry = { at: now(), usedAt: now(), kind, query, scope, ops: s.ops, live: s.live, refreshing: true, promise: s.promise };
      entry.freshPromise = entry.promise;
      cache.set(key, entry);
      if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
      try {
        const data = await entry.promise;
        entry.data = data;
        entry.at = now();
        entry.refreshing = false;
        entry.freshPromise = null;
        return { entry, data: await full(data) };
      } catch (error) {
        entry.refreshing = false;
        entry.freshPromise = null;
        if (cache.get(key) === entry) cache.delete(key);
        throw error;
      }
    }
    // Fon yangilanishi ketayotgan bo'lsa — eski natija beriladi (yangisi bir necha soniyada keladi)
    // Eskirgan bazadan berilgan natija (aged) — 1 daqiqadan keyin qayta yig'iladi (fondagi yangi natija bazaga tushgan bo'ladi)
    const ttl = entry && entry.data && entry.data.aged ? 60000 : CACHE_MS;
    if (entry && now() - entry.at > ttl && !entry.refreshing) {
      cache.delete(key);
      entry = null;
    }
    if (entry) entry.fromCache = !!entry.data;
    if (!entry) {
      const s = startSearch();
      entry = { at: now(), kind, query, scope, ops: s.ops, live: s.live, promise: s.promise };
      cache.set(key, entry);
      if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
      entry.promise.then(data => {
        entry.data = data;
        entry.at = now();
      }, () => cache.delete(key));
    }
    entry.usedAt = now();
    const data = await full(entry.data || await entry.promise);
    return { entry, data };
  }

  // Fon yangilash: faol qidiruvlar (sayt, bot, agentlar) har refreshMs da operatorlardan qayta tortiladi
  function refreshDue() {
    if (!refreshMs) return [];
    const t = now();
    const due = [];
    const failedOf = (entry) => entry.data.operators.filter(s => s.status === 'error' || s.status === 'busy').map(s => s.id);
    cache.forEach(entry => {
      if (!entry.data || entry.refreshing || entry.query.op) return;            // "yana yuklash" sahifalari yangilanmaydi
      if (t - (entry.usedAt || entry.at) > activeMs) return;                   // hech kim ko'rmayapti
      if (t - entry.at >= refreshMs - 30000) { due.push({ entry, at: entry.at }); return; }
      // Biror operator vaqtga sig'magan / band bo'lgan — 5 daqiqa kutilmaydi: 1 daqiqadan keyin faqat o'sha operator(lar) qayta so'raladi
      const failed = failedOf(entry);
      if (failed.length && t - (entry.retryAt || entry.at) >= 60000) due.push({ entry, at: entry.retryAt || entry.at, only: failed });
    });
    return due.sort((a, b) => a.at - b.at).slice(0, MAX_REFRESH);
  }
  // Navbat bilan, bir vaqtda REFRESH_PARALLEL ta qidiruv: aks holda 30 qidiruv × 15 operator navbatni (LIVE_MAX_QUEUE) to'ldirib,
  // haqiqiy foydalanuvchi qidiruvi "band" (busy) bo'lib qolardi. Oldingi aylanish tugamagan bo'lsa — yangisi boshlanmaydi.
  let ticking = false;
  async function refreshTick() {
    if (ticking) return 0;
    ticking = true;
    try {
      const due = refreshDue();
      due.forEach(job => { job.entry.refreshing = true; });
      let i = 0;
      await Promise.all(Array.from({ length: Math.min(REFRESH_PARALLEL, due.length) }, async () => {
        while (i < due.length) await refreshOne(due[i++]);
      }));
      return due.length;
    } finally { ticking = false; }
  }
  async function refreshOne({ entry, only }) {
    try {
      if (only) {
        // Faqat xato bergan operatorlar: natijasi eski ma'lumot ichida almashtiriladi, umumiy yangilash vaqti (at) o'zgarmaydi
        // Doiraning joriy ro'yxati (firma loginini almashtirgan bo'lsa — yangi login bilan)
        const ops = (entry.scope || PUBLIC).ops().filter(op => only.includes(op.id));
        const results = await Promise.all(ops.map(op => runOperator(entry.kind, op, entry.query)));
        const byId = new Map(results.map(r => [r.id, r]));
        const pick = ({ id, status, count, ms, error, more, next, cityApplied, stale, staleAt, dbAt, incomplete, stoppedBy, stats }) => ({ id, status, count, ms, error, more, next, cityApplied, stale, staleAt, dbAt, incomplete: !!incomplete, stoppedBy, stats });
        entry.data = Object.assign({}, entry.data, {
          offers: entry.data.offers.filter(o => !byId.has(o.opId)).concat(...results.map(r => r.offers)),
          operators: entry.data.operators.map(s => (byId.has(s.id) ? pick(byId.get(s.id)) : s))
        });
        entry.promise = Promise.resolve(entry.data);
        entry.retryAt = now();
      } else {
        entry.ops = (entry.scope || PUBLIC).ops();
        const prev = entry.data;
        const fresh = await searchAll(entry.kind, entry.query, entry.ops, entry.scope);
        // Limit tugagani uchun so'ralmagan operator — eski paketlari va holati qoladi (fon yangilanishi ularni o'chirmasin)
        const kept = new Set(fresh.operators.filter(s => s.error === 'throttled').map(s => s.id));
        entry.data = kept.size && prev ? Object.assign({}, fresh, {
          offers: fresh.offers.filter(o => !kept.has(o.opId)).concat(prev.offers.filter(o => kept.has(o.opId))),
          operators: fresh.operators.map(s => (kept.has(s.id) ? prev.operators.find(p => p.id === s.id) || s : s))
        }) : fresh;
        entry.promise = Promise.resolve(entry.data);
        entry.at = now();
        entry.retryAt = 0;
      }
    } catch (error) { /* keyingi aylanishda qayta urinadi */ } finally {
      entry.refreshing = false;
    }
  }
  let refreshTimer = null;
  if (refreshMs) {
    refreshTimer = setInterval(() => { runBackground(() => refreshTick()).catch(() => {}); }, Math.min(60000, Math.max(10000, Math.round(refreshMs / 5))));
    if (refreshTimer.unref) refreshTimer.unref();
  }

  // ---------- Rejali yig'ish: operatorlar limit ichida, bir tekis so'ralib, baza to'ldiriladi ----------
  // Ro'yxat: asosiy davlatlar × bugundan +7, +14, +3, +21, +28 kun (faqat shu kun — sayt so'rovi bilan bir xil kalit) × 7 tun × 2 katta.
  // Har operatorga soatiga nechta qidiruv: SAMO — soatlik limitning `share` qismi / SEARCH_COST (fondagi bitta qidiruv ≈ 8 so'rov:
  // tanlangan kunning 3 sahifasi + qo'shni kunlar 2×2 + sessiya), qolgan qismi foydalanuvchilarga; boshqalar (Pegas, Asialuxe) — perHour.
  // CAPTCHA pauzasidagi yoki limiti yetmayotgan operator so'ralmaydi. "Bu davlatga sotmaydi" — 24 soat shu davlat so'ralmaydi.
  // Bu fon ishi (bg.js): limitning LIVE_BG_SHARE qismidan oshmaydi, tinch soatlarda (tunda) ishlamaydi.
  // (2026-12-06: share 0.6 va targetMs 1 soat edi — har operator kun-u tun bir xil maromda so'ralib, CAPTCHA'ga tushardi.)
  const PF = prefetch ? Object.assign({
    countries: ['tr', 'ae', 'eg', 'th', 'vn', 'my'], nights: [7], adults: [2], centers: [7, 14, 3, 21, 28],
    share: 0.35, perHour: 4, tickMs: 120000, targetMs: 3 * 3600000, parallel: 2, searchCost: 8, startDelayMs: 60000
  }, prefetch) : null;
  const pf = new Map();          // operator -> { lastAt, jobs: [vaqtlar], skip: Map(davlat -> gacha), last: {...}, busy }
  const pfOf = (id) => { let s = pf.get(id); if (!s) { s = { lastAt: 0, jobs: [], skip: new Map(), last: null, busy: false }; pf.set(id, s); } return s; };
  const todayIso = () => new Date(now() + 5 * 3600000).toISOString().slice(0, 10);     // Toshkent vaqti
  function pfPlan() {
    const today = todayIso();
    const items = [];
    PF.centers.forEach(c => PF.countries.forEach(country => PF.nights.forEach(n => PF.adults.forEach(a => {
      items.push({ country, params: { country, date: isoShift(today, c), window: '0', nights: String(n), adults: String(a), children: '', from: 'tas' } });
    }))));
    return items;
  }
  const pausedUntil = (id) => {
    const lastCap = budget && budget.lastCaptchaOf ? budget.lastCaptchaOf(id) : 0;
    return Math.max(captchaUntil.get(id) || 0, lastCap ? lastCap + pauseFor(id) : 0);
  };
  const usesBudget = (op) => !!budget && !op.adapter;                 // limit faqat SAMO so'rovlariga (samo.js http)
  // Bitta qidiruv narxi (so'rovlarda): kichik limitli operatorda 2 sahifa + qo'shni kunlar + sessiya
  const pfCost = () => PF.searchCost;
  function pfPerHour(op) {
    if (!usesBudget(op)) return PF.perHour;
    return Math.max(1, Math.floor(budget.limitOf(op.id) * PF.share / pfCost(op)));
  }
  function pfNext(op) {
    const s = pfOf(op.id), t = now();
    if (s.busy || t - s.lastAt < 3600000 / pfPerHour(op)) return null;
    if (pausedUntil(op.id) > t) return null;
    if (usesBudget(op) && budget.headroom(op.id, { background: true }) < pfCost(op)) return null;
    let best = null;
    for (const item of pfPlan()) {
      if ((s.skip.get(item.country) || 0) > t) continue;
      let query;
      try { query = queryOf('tours', item.params); } catch (e) { continue; }
      const g = lastGood.get(goodKey('tours', op, query));
      if (currentGen(g) && t - g.at < PF.targetMs) continue;
      best = { item, query };                                   // ro'yxat tartibida birinchi eskirgani (yaqin sanalar, asosiy davlatlar oldin)
      break;
    }
    return best;
  }
  async function pfRun(op, job) {
    const s = pfOf(op.id);
    s.busy = true; s.lastAt = now(); s.jobs.push(now());
    while (s.jobs.length && now() - s.jobs[0] > 24 * 3600000) s.jobs.shift();
    try {
      const r = await runBackground(() => runOperator('tours', op, job.query, { fresh: true }));
      s.last = { at: now(), country: job.item.country, date: job.query.date, status: r.status, error: r.error || null, count: r.stale ? 0 : r.count };
      if (r.status === 'no_country' || r.status === 'no_departure' || r.status === 'no_mapping') s.skip.set(job.item.country, now() + 24 * 3600000);
    } catch (e) { s.last = { at: now(), country: job.item.country, date: job.query.date, status: 'error', error: 'failed', count: 0 }; }
    finally { s.busy = false; }
  }
  let pfTicking = false;
  async function prefetchTick() {
    if (!PF || pfTicking) return 0;
    if (budget && budget.quiet && budget.quiet()) return 0;           // tunda rejali yig'ish yo'q
    pfTicking = true;
    try {
      const jobs = [];
      for (const op of publicOperators()) {
        if (jobs.length >= PF.parallel) break;
        const job = pfNext(op);
        if (job) jobs.push(pfRun(op, job));
      }
      await Promise.all(jobs);
      return jobs.length;
    } finally { pfTicking = false; }
  }
  function prefetchStats() {
    if (!PF) return null;
    const t = now();
    const plan = pfPlan();
    return {
      plan: plan.length, targetMin: Math.round(PF.targetMs / 60000), countries: PF.countries, centers: PF.centers,
      operators: publicOperators().map(op => {
        const s = pfOf(op.id);
        let fresh = 0;
        plan.forEach(item => {
          let q; try { q = queryOf('tours', item.params); } catch (e) { return; }
          const g = lastGood.get(goodKey('tours', op, q));
          if (currentGen(g) && t - g.at < PF.targetMs) fresh++;
        });
        return { id: op.id, perHour: pfPerHour(op), jobsHour: s.jobs.filter(x => t - x < 3600000).length, jobsDay: s.jobs.length,
          lastAt: s.lastAt || null, last: s.last, fresh, skipped: [...s.skip.entries()].filter(([, until]) => until > t).map(([c]) => c),
          pausedUntil: pausedUntil(op.id) > t ? pausedUntil(op.id) : null };
      })
    };
  }
  let pfTimer = null, pfStart = null;
  if (PF && PF.tickMs) {
    pfStart = setTimeout(() => {
      prefetchTick().catch(() => {});
      pfTimer = setInterval(() => { prefetchTick().catch(() => {}); }, PF.tickMs);
      if (pfTimer.unref) pfTimer.unref();
    }, PF.startDelayMs);
    if (pfStart.unref) pfStart.unref();
  }

  function queryOf(kind, params) {
    if (!ROUTES['/api/live/' + kind]) throw new Error('bad kind');
    const url = new URL('http://local/api/live/' + kind + '?' + new URLSearchParams(params));
    const query = parseLiveQuery(kind, url, { countries: samo.COUNTRY_RU, now });
    if (!query) throw new Error('bad query');
    return query;
  }

  // Server ichidan (Telegram bot): so'rov tekshiriladi xuddi saytdagidek, natija keshdan
  // opts.fresh — saytdagi "Qidirish" (fresh=1) bilan bir xil yo'l
  async function search(kind, params, opts = {}) {
    return (await cachedSearch(kind, queryOf(kind, params), !!opts.fresh)).data;
  }

  // Ovozli agent (server/voice): umumiy + firmaning o'z operatorlari, lekin ko'pi bilan waitMs kutiladi — telefondagi mijoz
  // sekin operatorni kutib o'tirmasin. Ulgurmagan operatorlar operators ro'yxatida "pending"; ularning natijasi keshga tushadi,
  // shuning uchun xuddi shu so'rov qayta berilsa — to'liqroq javob chiqadi (operatorga ikkinchi so'rov ketmaydi).
  async function searchWithin(kind, params, { agency = null, waitMs = 15000 } = {}) {
    const query = queryOf(kind, params);
    const own = agencyScope(agency);
    if (AGENT_ONLY && !own) return { searchId: '', offers: [], operators: [], at: now() };
    const scopes = [AGENT_ONLY ? null : PUBLIC, own];
    const all = Promise.all(scopes.map(scope => scope && cachedSearch(kind, query, false, scope, { progressive: true })
      .then(r => r.data && r.data.settled)));
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, waitMs); });
    await Promise.race([all, late]).finally(() => clearTimeout(timer));
    all.catch(() => {});                                   // kech kelgan xato (muddat tugagandan keyin) jarayonni yiqitmasin
    const [pub, mine] = scopes.map(scope => {
      const entry = scope && cache.get(cacheKey(scope, kind, query));
      if (!entry) return null;
      const waiting = !entry.data || entry.data.operators.some(o => o.status === 'pending');
      return { entry, data: waiting && entry.live && entry.live.snapshot ? entry.live.snapshot() : entry.data };
    });
    if (!pub && !mine) throw new Error('search failed');
    return pub && mine ? mergeOwn(pub, mine) : (pub || mine).data;
  }

  // Agent topshirig'i har safar operatorning joriy narxini so'raydi; faqat bir vaqtdagi bir xil so'rovlar birlashtiriladi.
  const oneCache = new Map();
  async function searchOne(kind, operatorId, params) {
    const operator = allOperators().find(op => op.id === operatorId);
    if (!operator) throw new Error('unknown operator');
    const query = queryOf(kind, params);
    const key = kind + JSON.stringify(query);
    const oneKey = key + '|' + operatorId;
    let entry = oneCache.get(oneKey);
    const hit = !!(entry && entry.refreshing);
    if (!hit) {
      entry = { at: now(), refreshing: true };
      entry.promise = runOperator(kind, operator, query);
      oneCache.set(oneKey, entry);
      if (oneCache.size > MAX_CACHE) oneCache.delete(oneCache.keys().next().value);
      entry.promise.then(() => {
        entry.at = now();
        entry.refreshing = false;
        oneCache.delete(oneKey);
      }, () => oneCache.delete(oneKey));
    }
    const result = await entry.promise;
    // Agent topshirig'i ham qidiruv jurnaliga (o'z ID'si bilan); bir vaqtdagi bir xil so'rov bitta yozuv
    if (!hit && !entry.searchId) {
      entry.searchId = newSearchId();
      logSearch({ id: entry.searchId, at: entry.at, ms: result.ms || 0, kind, scope: 'agent', sent: sentOf(kind, query), operators: [opView(result)] });
    }
    return Object.assign({}, result, { cached: hit, at: entry.at, searchId: entry.searchId });
  }

  // ---------- Yakka test (owner/admin panel): aynan BITTA operator, bazasiz — operatorning o'zidan ----------
  // Oddiy qidiruv bilan bir xil yo'l (navbat, limit, CAPTCHA pauzasi, sahifalash, filtrlar) — boshqa operatorlar ishga tushmaydi.
  // CAPTCHA pauzasi yoki "sayt o'chiq" pauzasida so'rov yuborilmaydi (paused) — test himoyani chetlab o'tmaydi va qayta urinmaydi.
  // Natija: holat, navbatda/operatorni kutgan vaqt, hisob (qaytgan → o'qilgan → filtrdan o'tgan → ko'rinadigan), namunaviy narxlar
  // (operatorning summasi o'zgarishsiz), bazadagi saqlangan natija va shu mezonlardagi oxirgi umumiy qidiruv bilan solishtirish.
  function checkQuery(kind, params) { queryOf(kind, params); return true; }
  async function testOne(kind, operatorId, params) {
    const operator = allOperators().find(op => op.id === operatorId);
    if (!operator) { const e = new Error('unknown operator'); e.code = 'unknown_operator'; throw e; }
    const query = queryOf(kind, params);
    const saved = lastGood.get(goodKey(kind, operator, query));
    const at = now();
    const result = await runOperatorFresh(kind, operator, query, { queuedAt: at });
    // Muvaffaqiyatli javob bazaga ham (oddiy qidiruv kabi) — xato bo'lsa eski natija bilan almashtirilmaydi (test xom holatni ko'rsatadi)
    if (result.status !== 'error' && result.status !== 'busy') withStale(kind, operator, query, result);
    const searchId = newSearchId();
    const sent = sentOf(kind, query);
    logSearch({ id: searchId, at, ms: now() - at, kind, scope: 'test', sent, operators: [opView(result)] });
    const logged = searchLogList[searchLogList.length - 1].operators[0];
    // Shu mezonlar bilan oxirgi umumiy qidiruv (sayt/bot) — shu operator u yerda nima bo'lgan
    const same = (s) => ['country', 'from', 'date', 'dateTo', 'nights', 'adults', 'children', 'city', 'hotel'].every(k => (s[k] || null) === (sent[k] || null));
    const general = searchLogList.slice().reverse().find(e => e.scope !== 'test' && e.scope !== 'agent' && same(e.sent) && e.operators.some(o => o.id === operator.id));
    const g = general && general.operators.find(o => o.id === operator.id);
    return Object.assign({ searchId, at, kind, sent, outcome: logged.outcome, siteWaitMs }, opView(result), {
      overSiteWait: (result.queueMs || 0) + (result.opMs || 0) > siteWaitMs,
      // Yangi (operatordan hozir) va saqlangan (bazadagi oldingi) natija — alohida
      source: result.sent ? 'operator' : 'not_sent',
      saved: saved && currentGen(saved) ? { at: saved.at, count: (saved.offers || []).length, status: saved.status || null } : null,
      general: g ? { searchId: general.id, at: general.at, outcome: g.outcome, count: g.count, queueMs: g.queueMs, opMs: g.opMs, source: g.source } : null,
      sample: (result.offers || []).slice(0, 3).map(o => ({
        hotel: o.hotel, city: o.city || '', checkIn: o.checkIn, depDate: o.depDate || null, nights: o.nights, hotelNights: o.hotelNights || null,
        room: o.room || '', meal: o.meal || '', tariff: o.tariff || '', price: o.price, currency: 'USD',
        ...(o.opPrice != null ? { opPrice: o.opPrice, opCurrency: o.opCurrency } : {}), avail: o.avail || null, seats: o.seats || null
      }))
    });
  }

  // Firma operatorlarini o'zgartirdi (login almashdi, uzildi): uning kabinet sessiyalari va keshlangan natijalari tashlanadi
  function forgetAgency(agencyId, operatorId) {
    const prefix = 'a:' + agencyId + ':';
    Object.values(ADAPTERS).forEach(a => { if (typeof a.resetAuth === 'function') a.resetAuth(operatorId ? prefix + operatorId : prefix); });
    [...cache.keys()].filter(k => k.startsWith(prefix)).forEach(k => cache.delete(k));
  }

  // Bron oldidan tekshiruv: taklif serverning o'zi operatordan olgan natijada bormi, narxi va joyi qanday.
  // Brauzer yuborgan narxga ishonilmaydi (2026-12-06 audit). v = { kind, params: {country, date, nights, adults, children, from,
  // city?, hotel?}, opId, hotel, room, meal, tour, checkIn }; agencyCtx — firmaning o'z kabinetlari (bo'lsa, avval ular).
  // Natija: { status: 'ok' | 'sold_out', price, at } | { status: 'not_found' } | { status: 'bad_request' }
  const VERIFY_MAX_AGE = 6 * 3600000;
  function verifyOffer(v, agencyCtx) {
    if (!v || typeof v !== 'object' || !searches[v.kind] || v.kind === 'flights') return { status: 'bad_request' };
    const p = v.params && typeof v.params === 'object' ? v.params : {};
    const sp = new URLSearchParams();
    ['country', 'date', 'nights', 'adults', 'children', 'from', 'city', 'hotel'].forEach(k => {
      if (p[k] != null && String(p[k]).length <= 200) sp.set(k, String(p[k]));
    });
    sp.set('window', '0');
    const query = parseLiveQuery(v.kind, new URL('http://local/?' + sp), { countries: samo.COUNTRY_RU, now });
    if (!query) return { status: 'bad_request' };
    const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
    const scopes = [agencyScope(agencyCtx), PUBLIC].filter(Boolean);
    for (const scope of scopes) {
      const op = scope.ops().find(o => o.id === v.opId);
      if (!op) continue;
      const nk = nearKey(v.kind, op, query);
      const t = now();
      const hits = [];
      lastGood.near(nk, 50).forEach(entry => {
        if (!currentGen(entry) || t - entry.at > VERIFY_MAX_AGE) return;
        (entry.offers || []).forEach(o => {
          if ((o.checkIn || null) !== (v.checkIn || null) || norm(o.hotel) !== norm(v.hotel) || norm(o.room || 'std') !== norm(v.room || 'std')) return;
          if (v.meal && norm(o.mealRaw || o.meal) !== norm(v.meal) && norm(o.meal) !== norm(v.meal)) return;
          if (v.tour != null && v.tour !== '' && norm(o.tour) !== norm(v.tour)) return;
          // Aynan shu paket: tarif, mehmonxona tunlari ("6+1"), jo'nash — brauzer yuborgan bo'lsa (eski brauzer yubormaydi)
          if (v.tariff && norm(o.tariff) !== norm(v.tariff)) return;
          if (v.hotelNights && Number(o.hotelNights || 0) !== Number(v.hotelNights)) return;
          if (v.depDate && o.depDate && o.depDate !== v.depDate) return;
          if (v.offerId && o.offerId && String(o.offerId) !== String(v.offerId)) return;
          if (typeof v.dep === 'number' && typeof o.dep === 'number' && o.dep !== v.dep) return;
          hits.push({ o, at: entry.at });
        });
      });
      if (!hits.length) continue;
      // Eng yangi natija; unda bir nechta bo'lsa — eng arzoni
      const newest = Math.max(...hits.map(h => h.at));
      const best = hits.filter(h => h.at === newest).sort((a, b) => byPrice(a.o, b.o))[0];
      if (!(best.o.price > 0)) return { status: 'no_price', at: best.at };
      const sold = best.o.avail === 'stop' || best.o.seats === 'none';
      return { status: sold ? 'sold_out' : 'ok', price: best.o.price, at: best.at };
    }
    return { status: 'not_found' };
  }

  return {
    handle, search, searchWithin, searchOne, testOne, checkQuery, authStatus, OPERATORS: enabledOperators, allOperators, stats: () => limiter.stats(), verifyOffer,
    refreshTick, refreshMs, forgetAgency, searchLog,
    // Owner panel → Operatorlar: operator × yo'nalish matritsasi (faqat haqiqiy qidiruvlardan)
    coverageMatrix: () => (coverage ? coverage.matrix(allOperators().map(op => ({ id: op.id, name: op.name }))) : null),
    // Owner panel → Operatorlar: so'rovlar soni (1 soat / 24 soat), limit, CAPTCHA'lar, pauza
    budgetStats: () => ({
      settings: budget ? budget.settings : null,
      prefetch: prefetchStats(),
      operators: (budget ? budget.stats() : []).map(s => {
        const until = Math.max(captchaUntil.get(s.id) || 0, s.lastCaptcha ? s.lastCaptcha + pauseFor(s.id) : 0);
        return Object.assign(s, { pausedUntil: until > now() ? until : null });
      })
    }),
    setOperatorLimit: (id, limit) => (budget ? budget.setLimit(id, limit) : null),
    prefetchTick, prefetchStats,
    stop: () => {
      if (refreshTimer) clearInterval(refreshTimer); refreshTimer = null;
      if (coverage) coverage.stop();
      if (pfStart) clearTimeout(pfStart); if (pfTimer) clearInterval(pfTimer); pfStart = pfTimer = null;
      lastGood.close();
    }
  };
}

// Login/parolni tekshirish: operatorning o'z kirish formasi orqali bir marta kiriladi (sessiya saqlanmaydi).
// Natija: { ok: true } yoki { ok: false, error: auth_failed | no_form | verification_required | unreachable | unsupported }
async function verifyLogin(op, creds, { timeoutMs = 30000, fetchImpl } = {}) {
  const adapter = op && SEARCHABLE_PLATFORMS.has(op.adapter || 'samo') ? adapterOf(op) : null;
  if (!adapter || typeof adapter.logon !== 'function') return { ok: false, error: 'unsupported' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    await adapter.logon(op, creds, ctrl.signal, fetchImpl);
    return { ok: true };
  } catch (error) {
    const code = error && error.code;
    if (code === 'LIVE_AUTH_FAILED') return { ok: false, error: 'auth_failed' };
    if (code === 'LIVE_AUTH_NO_FORM') return { ok: false, error: 'no_form' };
    if (code === 'LIVE_VERIFICATION_REQUIRED') return { ok: false, error: 'verification_required' };
    return { ok: false, error: 'unreachable' };
  } finally { clearTimeout(timer); }
}

module.exports = { createLive, configFromEnv, parseLiveQuery, verifyLogin, OPERATORS, SEARCHABLE_PLATFORMS };
