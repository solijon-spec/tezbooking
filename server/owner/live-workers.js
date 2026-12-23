'use strict';

/*
 * Agent ishchilari (worker adapterlar) — saytning jonli qidiruvi orqali (server/live, SAMO "Поиск тура" sahifalari).
 *
 * Main Agent topshirig'i (davlat, kurort, sana, kechalar, kishilar, mehmonxona, ...) har bir ulangan operator ishchisiga tarqatiladi.
 * Ishchi shu operatorning "Поиск тура" sahifasidan turlarni oladi (sayt va Telegram bot bilan umumiy kesh),
 * so'ng topshiriq bo'yicha saralaydi: kurort/shahar, mehmonxona nomi, ovqatlanish, yulduz, byudjet. Himoya chetlab o'tilmaydi.
 * .env da operator logini bo'lsa (OPERATOR_<ID>_LOGIN/_PASSWORD) — qidiruv agentlik kabineti orqali (server/live/samo.js),
 * kirish holati Owner bazasiga yoziladi (websites.auth_status, last_successful_login; parol yozilmaydi).
 *
 * Sayt operatorlari (server/live OPERATORS) bilan Owner bazasidagi operatorlar id'lari: "vietra" -> "vietratour",
 * qolganlari bir xil. Jonli ulagichi yo'q operatorlar (masalan, Rezlive) "Ulanmagan" bo'lib qoladi.
 */

const { DESTINATIONS, countryCode } = require('../../js/agent-parser.js');
const { hotelMatcher, preferSameHotel } = require('../live/hotel-match');
const { findCity } = require('../../js/cities.js');
const { hasCredentials } = require('../live/credentials');
const { paxMatches } = require('../live/samo');

const MAX_AGENT_PAGES = 12;
const SITE_TO_LIVE = {
  aqua: 'aqua', crystalbay: 'crystalbay', kompas: 'kompas', prestige: 'prestige', vietra: 'vietratour',
  fstravel: 'fstravel', kazunion: 'kazunion', centrum: 'centrum', flykhiva: 'flykhiva', easybooking: 'easybooking',
  selfie: 'selfie', savtour: 'savtour', malva: 'malva',
  // faqat agentlik logini bilan (server/live/pegas.js, asialuxe.js): login .env da bo'lsagina ulanadi
  pegas: 'pegas', asialuxe: 'asialuxe'
};
// Har bir jonli ishchining o'z vaqt chegarasi (navbat sozlamasidagi search_timeout_seconds dan kichik bo'lsa — shunisi).
// Agent 12 tagacha sahifa oladi: SAMO sahifasi 15–40 s (FS Travel sahifasi 1000 qator). 2026-12-01: sozlama 10 s bo'lganda
// FS Travel ishchisi har safar worker_timeout bilan tugardi, saytdagi xuddi shu qidiruv esa 30 s da 2000 paket berardi.
const DEFAULT_TIMEOUT_MS = 120000;
const SLOW_TIMEOUT_MS = { pegas: 120000, asialuxe: 180000, fstravel: 180000 };
const MAX_OFFERS = 800;   // bitta operatordan (service.completeExecution chegarasi 1000)

// Kurort nomi -> operator yozadigan shahar/hudud nomlari (so'z boshi bo'yicha). "Antalya" — butun Antaliya sohili.
const ALANYA = ['alany', 'алань', 'avsallar', 'авсаллар', 'konakli', 'конаклы', 'okurcalar', 'окурджалар', 'incekum', 'инджекум',
  'mahmutlar', 'махмутлар', 'turkler', 'тюрклер', 'payallar', 'паяллар', 'kargicak', 'каргыджак'];
const REGIONS = {
  antalya: ['antal', 'анталь', 'анталия', 'kemer', 'кемер', 'belek', 'белек', 'side', 'сиде', 'lara', 'лара', 'kundu', 'кунду',
    'konyaalt', 'коньяалт', 'beldibi', 'бельдиби', 'tekirova', 'текиров', 'goynuk', 'гейнюк', 'camyuva', 'чамьюв', 'kiris', 'кириш',
    'manavgat', 'манавгат', 'evrenseki', 'эвренсеки', 'kizilagac', 'кызылагач', 'kizilot', 'кызылот', 'titreyengol', 'титрейенгель',
    'colakli', 'чолаклы', 'sorgun', 'соргун', 'bogazkent', 'богазкент', 'kadriye', 'кадрие'].concat(ALANYA),
  alanya: ALANYA,
  hurghada: ['hurghad', 'хургад', 'makadi', 'макади', 'sahl hasheesh', 'сахл хашиш', 'soma bay', 'сома бей', 'el gouna', 'эль гуна',
    'safaga', 'сафага'],
  'sharm el sheikh': ['sharm', 'шарм', 'nabq', 'набк', 'naama', 'наама'],
  phuket: ['phuket', 'пхукет', 'patong', 'патонг', 'karon', 'карон', 'kata', 'ката', 'kamala', 'камала', 'bang tao', 'банг тао'],
  bali: ['bali', 'бали', 'kuta', 'кута', 'nusa dua', 'нуса дуа', 'ubud', 'убуд', 'seminyak', 'семиньяк', 'jimbaran', 'джимбаран',
    'sanur', 'санур', 'canggu', 'чангу', 'legian', 'легиан'],
  dubai: ['dubai', 'дубай', 'дубаи', 'deira', 'дейра', 'jumeirah', 'джумейр', 'bur dubai', 'бур дубай',
    // Dubay tumanlari (operatorlar mehmonxona shahri o'rniga tumanni yozadi)
    'barsha', 'барша', 'marina', 'марина', 'jbr', 'downtown', 'даунтаун', 'business bay', 'бизнес бей', 'palm', 'пальм',
    'karama', 'карама', 'bur dubai', 'al quoz', 'аль куоз', 'tecom', 'теком', 'jlt', 'jvc', 'silicon oasis', 'силикон',
    'garhoud', 'гархуд', 'naif', 'наиф', 'satwa', 'сатва', 'creek', 'крик', 'festival city', 'фестивал'],
  'nha trang': ['nha trang', 'нячанг', 'нья чанг', 'cam ranh', 'камрань'],
  'phu quoc': ['phu quoc', 'фукуок', 'фу куок', 'duong dong', 'зыонг донг'],
  'da nang': ['da nang', 'danang', 'дананг', 'да нанг', 'hoi an', 'хойан', 'хой ан']
};
// Butun davlat bitta kurort (Maldiv orollari) — filtr qo'llanmaydi
const WHOLE_COUNTRY = new Set(['mv']);

const norm = (s) => ' ' + String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';

// Topshiriqdagi kurort -> moslik funksiyasi (null — filtr yo'q, butun davlat)
function destinationMatcher(destination, country) {
  const text = String(destination || '').trim();
  if (!text || WHOLE_COUNTRY.has(country) || countryCode(text) === country) return null;
  // "Antalya", "Antalyaga", "Анталья", "Дубае" — tahlilchidagi kabi so'z boshi bo'yicha (4+ harf)
  const typed = norm(text);
  const known = DESTINATIONS.find(([name, , aliases]) => [name].concat(aliases).some(alias => {
    const a = norm(alias).trim();
    return typed.includes(' ' + a + ' ') || (a.length >= 4 && typed.includes(' ' + a));
  }));
  const aliases = known
    ? (REGIONS[known[0].toLowerCase()] || []).concat(known[2], [known[0]])
    : [text];
  const wanted = [...new Set(aliases.map(a => norm(a).trim()).filter(a => a.length >= 3))];
  if (!wanted.length) return null;
  return (offer) => {
    const where = norm(offer.city) + norm(offer.hotel);
    return wanted.some(a => where.includes(' ' + a));
  };
}

const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const hhmm = (m) => String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const AVAILABILITY = { ok: 'available', few: 'available', req: 'on_request' };
const SEAT_AVAILABILITY = { ok: 'available', few: 'few_left', none: 'sold_out' };
const soldOut = (o) => o.avail === 'stop' || o.seats === 'none';
// Paket jo'naydigan kun: reys sanasi, bo'lmasa (GDS) mehmonxonaga kirish sanasi — saytdagi P.dayOf bilan bir xil
const departureDay = (o) => (o && (o.depDate || o.checkIn)) || null;
const stayNights = (o) => (Number.isInteger(o.hotelNights) && o.hotelNights > 0 && o.hotelNights < o.nights ? o.hotelNights : o.nights);

// Jonli taklif (samo.js) -> agent taklifi (normalize.js kutadigan ko'rinish)
function toAgentOffer(o, parameters, sourceUrl) {
  const route = o.fromCode && o.toCode ? o.fromCode + ' → ' + o.toCode : '';
  const when = o.depDate ? o.depDate + (o.dep != null ? ' ' + hhmm(o.dep) : '') : '';
  return {
    hotelName: o.hotel,
    sourceUrl,
    totalPrice: o.price,
    currency: 'USD',
    hotelStars: Number.isInteger(o.stars) && o.stars >= 1 ? o.stars : undefined,
    hotelLocation: o.city || undefined,
    city: o.city || undefined,
    roomType: o.room || undefined,
    mealPlan: o.meal,
    checkIn: o.checkIn,
    // Chiqish: mehmonxona tunlari bo'yicha. "6+1" (tungi reys) paketda mehmonxona 6 tun — kirish + 7 emas, + 6 (sayt bilan bir xil)
    checkOut: o.checkIn && (stayNights(o)) ? addDays(o.checkIn, stayNights(o)) : undefined,
    nights: o.nights,
    adults: parameters.adults,
    children: (parameters.childrenAges || []).length,
    childAges: (parameters.childrenAges || []).slice(),
    // Paket kimligi: tarif (SAMO spoKey), operator taklif/paket ID'si, mehmonxona tunlari ("6+1")
    tariff: o.tariff || undefined,
    packageId: o.offerId || o.tourKey || undefined,
    hotelNights: Number.isInteger(o.hotelNights) ? o.hotelNights : undefined,
    availability: soldOut(o) ? 'sold_out' : AVAILABILITY[o.avail] || 'unknown',
    seatAvailability: SEAT_AVAILABILITY[o.seats] || 'unknown',
    flightIncluded: true,               // tur paket qidiruvi (search_tour): parvoz paket ichida
    flightIncludedVerified: true,
    departure: [route, when].filter(Boolean).join(' · ') || undefined,
    gds: !!o.gds,
    verified: false                     // narx operatorning ochiq qidiruv sahifasidan; bron paytida operator tasdiqlaydi
  };
}

// Topshiriq bo'yicha saralash: kurort, ovqatlanish, yulduz, byudjet. Faqat joyi bor (yoki kam qolgan) paketlar qaytariladi —
// sotuvdan chiqqan / joyi yo'q paketlar tashlanadi (hammasi sotilgan bo'lsa — jurnalda "no_seats").
function selectOffers(offers, parameters, { uzsRate, limit, cityApplied = false }) {
  let list = offers.filter(o => o && o.hotel && o.price > 0);
  // Faqat so'ralgan kunda JO'NAYDIGAN paketlar (sayt asosiy natijasidagidek). Operator filtri mehmonxonaga kirish sanasi bo'yicha:
  // tunda uchadigan reysda (Kompas: Maldiv, Shri-Lanka, Tailand, Vyetnam...) "kirish = so'ralgan kun" qatorlari bir kun OLDIN
  // jo'naydi. 2026-12-13 gacha agent ularni ham olib, "aynan so'ralgan kun" deb birinchi qo'yardi (saytda ular "Yaqin sanalar"da).
  // Jo'nash ham, kirish sanasi ham yo'q paket qoldiriladi (operator o'zi shu sana bo'yicha bergan).
  const beforeDate = list.length;
  if (parameters.date) list = list.filter(o => !departureDay(o) || departureDay(o) === parameters.date);
  const offDay = beforeDate - list.length;
  // Tunlar va yo'lovchi tarkibi ham so'rovdagidek bo'lishi kerak: bazadagi eski natija yoki operator filtrni e'tiborsiz qoldirsa
  // (masalan, bolali so'rovga kattalar narxi, 7 kecha o'rniga 8) — bu boshqa paket, agentga berilmaydi.
  const nights = Number(parameters.nights) || 0;
  if (nights) list = list.filter(o => !o.nights || o.nights === nights);
  if (parameters.adults) list = list.filter(o => paxMatches(o.pax, parameters.adults, parameters.childrenAges || []));
  const dateFiltered = beforeDate > 0 && list.length === 0;
  const allSoldOut = list.length > 0 && list.every(soldOut);
  list = list.filter(o => !soldOut(o));
  // Operator shaharni o'zi filtrlagan bo'lsa (SAMO TOWNS, Pegas hudud, Asialuxe shahar) — nom bo'yicha qayta saralanmaydi:
  // operator tumanni yozadi ("Султанахмет" — Istanbul), nom bo'yicha saralash ularni tashlab yuborardi
  // Mehmonxona nomi berilgan bo'lsa — kurort bo'yicha qayta saralanmaydi: mehmonxona aniqroq, operator uni o'zi topgan.
  // (2026-11-26: "Orchid Hotel Al Barsha" — Kompas va Centrum 100 tadan paket topgan, lekin "Al Barsha" Dubay nomlari
  // ro'yxatida yo'qligi uchun hammasi "destination_no_match" bo'lib tashlangan edi)
  const matchesPlace = cityApplied || parameters.hotelName ? null : destinationMatcher(parameters.destination, parameters.country);
  const before = list.length;
  if (matchesPlace) list = list.filter(matchesPlace);
  const placeFiltered = !!matchesPlace && before > 0 && list.length === 0;
  // Topshiriqda mehmonxona nomi bo'lsa — faqat shu mehmonxona paketlari
  const matchesHotel = parameters.hotelName ? hotelMatcher(parameters.hotelName) : null;
  const beforeHotel = list.length;
  if (matchesHotel) list = preferSameHotel(list.filter(o => matchesHotel(o.hotel)), parameters.hotelName, o => o.hotel);
  const hotelFiltered = !!matchesHotel && beforeHotel > 0 && list.length === 0;
  if (parameters.mealPlan) list = list.filter(o => o.meal === parameters.mealPlan || (parameters.mealPlan === 'AI' && o.meal === 'UAI'));
  if (parameters.hotelStars) list = list.filter(o => o.stars >= parameters.hotelStars);
  if (parameters.budget) {
    const cap = parameters.currency === 'USD' ? parameters.budget
      : parameters.currency === 'UZS' && uzsRate > 0 ? parameters.budget / uzsRate : null;   // EUR kursi yo'q — filtr qo'llanmaydi
    if (cap) list = list.filter(o => o.price <= cap);
  }
  list.sort((a, b) => Number(soldOut(a)) - Number(soldOut(b)) || a.price - b.price || (a.avail === 'req') - (b.avail === 'req'));
  return { offers: list.slice(0, limit), placeFiltered, hotelFiltered, dateFiltered, offDay, soldOut: allSoldOut };
}

function liveParams(parameters) {
  const params = {
    country: parameters.country, date: parameters.date, nights: String(parameters.nights),
    // Faqat so'ralgan kun — sayt va Telegram bot bilan bir xil (kesh umumiy). 2026-12-06 gacha ±3 kun so'ralardi.
    adults: String(parameters.adults), from: parameters.departureAirport || 'tas', window: '0'
  };
  if ((parameters.childrenAges || []).length) params.children = parameters.childrenAges.join(',');
  if (parameters.hotelName) params.hotel = parameters.hotelName;    // operatorning o'zida mehmonxona filtri
  // Kurort nomi: ko'p shaharli operator (Asialuxe) avval shu shaharni qidiradi; butun davlat bo'lsa — uzatilmaydi
  // Ro'yxatdagi shahar bo'lsa — uning id'si (sayt filtri bilan bir xil kalit, kesh umumiy): operator o'z shahar filtri bilan qidiradi
  if (parameters.destination && countryCode(parameters.destination) !== parameters.country) {
    const known = findCity(parameters.destination, parameters.country);
    params.city = known ? known.id : parameters.destination;
  }
  return params;
}

function workerError(code) {
  return Object.assign(new Error('live worker: ' + code), { code });
}

/*
 * Ishchilarni ro'yxatga olish va operatorlarni "ulangan" deb belgilash.
 *   live: createLive() natijasi (searchOne kerak), service: Owner service, workers: worker registry
 *   maxOffers: bitta operatordan nechta eng arzon taklif (1..800), uzsRate: so'm byudjetini USD ga o'tkazish uchun
 */
function registerLiveWorkers({ live, service, workers, maxOffers = MAX_OFFERS, uzsRate = 0, now = Date.now }) {
  const limit = Math.max(1, Math.min(MAX_OFFERS, Number(maxOffers) || MAX_OFFERS));
  const liveOps = new Map((live.OPERATORS || []).map(op => [op.id, op]));
  const known = new Set(service.listWebsites().map(site => site.id));
  const registered = [];
  // Kabinetga kirish holati (parolsiz) Owner bazasiga: login yo'q / kutilmoqda / kirildi / kirib bo'lmadi
  function reportAuth(siteId, liveId) {
    if (typeof live.authStatus !== 'function' || typeof service.markAuthStatus !== 'function') return;
    try {
      const info = live.authStatus(liveId) || {};
      service.markAuthStatus(siteId, info.status, { at: info.at, error: info.error });
    } catch (error) { /* holat yozilmasa ham qidiruv natijasi buzilmaydi */ }
  }
  Object.entries(SITE_TO_LIVE).forEach(([siteId, liveId]) => {
    const operator = liveOps.get(liveId);
    if (!operator || !known.has(siteId) || workers.get(siteId)) return;
    if (operator.loginOnly && !hasCredentials(liveId)) return;          // loginsiz qidirib bo'lmaydi — "Ulanmagan" qoladi
    workers.register({
      operatorId: siteId,
      workerType: (operator.adapter || 'samo') + '-live',
      timeoutMs: SLOW_TIMEOUT_MS[liveId] || DEFAULT_TIMEOUT_MS,
      supports: parameters => !!parameters && typeof parameters.country === 'string',
      async execute(context) {
        const parameters = context.task.parameters;
        const started = now();
        if (context.signal.aborted) throw workerError('worker_aborted');
        const searchParams = liveParams(parameters);
        let result = await live.searchOne('tours', liveId, searchParams);
        reportAuth(siteId, liveId);
        if (context.signal.aborted) throw workerError('worker_aborted');
        // Operator CAPTCHA / inson tekshiruvini so'radi (yoki shu tekshiruv sabab pauzada): faqat shu operatorning ishi to'xtaydi,
        // xodimga topshiriladi (scheduler -> service.requireManualAction). Eski (stale) paketlar "topildi" deb berilmaydi,
        // "tur topilmadi" ham deyilmaydi; avtomatik qayta urinish yo'q.
        if (result.error === 'verification_required') throw workerError('verification_required');
        if (result.status === 'error' || result.status === 'busy') throw workerError(result.error || 'upstream_unavailable');
        // Operator hozir bloklagan / javob bermagan — oxirgi olingan paketlar (24 soat ichida) beriladi, jurnalda belgilanadi
        if (result.stale) context.log('stale_data', { ageMin: Math.round((now() - (result.staleAt || now())) / 60000), reason: String(result.error || '').slice(0, 40) });
        const cityApplied = !!result.cityApplied;
        const firstStats = result.stats || null, firstSearchId = result.searchId || null;
        const firstStatus = result.stale ? 'stale' : String(result.status || 'empty');
        const firstSource = result.stale ? 'stale' : result.dbAt ? 'db' : 'operator';
        let anyIncomplete = !!result.incomplete;
        const offers = Array.isArray(result.offers) ? result.offers.slice() : [];
        let pageCount = 1;
        // Joyi bor paketlar soni bo'yicha: sotilganlar chegaraga hisoblanmaydi (keyingi sahifalar olinadi)
        const bookable = () => offers.reduce((n, o) => n + (o && !soldOut(o) ? 1 : 0), 0);
        while (result.more && bookable() < limit && pageCount < MAX_AGENT_PAGES) {
          if (context.signal.aborted) throw workerError('worker_aborted');
          const page = Number(result.next);
          if (!Number.isInteger(page) || page < 2 || page > 100) {
            context.log('search_more_invalid', { page: result.next });
            break;
          }
          try {
            result = await live.searchOne('tours', liveId, Object.assign({}, searchParams, { op: liveId, page }));
          } catch (error) {
            context.log('search_more_failed', { page, errorCode: String(error.code || 'upstream_unavailable').replace(/[^a-z0-9_-]/gi, '').slice(0, 60) });
            break;
          }
          if (result.status === 'error' || result.status === 'busy') {
            context.log('search_more_failed', { page, errorCode: result.error || 'upstream_unavailable' });
            break;
          }
          if (Array.isArray(result.offers)) offers.push(...result.offers);
          if (result.incomplete) anyIncomplete = true;
          pageCount += 1;
        }
        if (result.more && bookable() < limit && pageCount >= MAX_AGENT_PAGES) {
          context.log('search_page_limit', { pageCount });
          anyIncomplete = true;                       // operatorda yana sahifalar bor — "Qisman natija"
        }
        const picked = selectOffers(offers, parameters, { uzsRate, limit, cityApplied });
        // Hisob (funnel): yuborilgan mezon -> operator sahifalari -> operator qaytargan -> o'qilgan -> filtrdan o'tgan -> tanlangan.
        // Qidiruv ID'si saytning qidiruv jurnalidagi yozuv bilan bog'laydi. Login/parol/cookie yozilmaydi.
        const st = firstStats || {};
        context.log('search_done', {
          searchId: firstSearchId || null,
          sent: { from: searchParams.from, country: searchParams.country, city: searchParams.city || null, date: searchParams.date,
            nights: Number(searchParams.nights), adults: Number(searchParams.adults), children: (parameters.childrenAges || []).length },
          status: firstStatus, source: firstSource, partial: anyIncomplete,
          recordCount: Math.min(1000, offers.length),
          pageCount,
          operatorPages: st.pages != null ? st.pages : null, operatorRows: st.read != null ? st.read : null,
          parsedRows: st.parsed != null ? st.parsed : null, keptRows: st.kept != null ? st.kept : null, dropped: st.drop || {},
          selected: picked.offers.length, offDay: picked.offDay,
          durationMs: now() - started
        });
        // Natija yo'qligi sababi jurnalda: no_country (operator bu davlatga sotmaydi), no_hotel (bu mehmonxona yo'q), empty, closed, ...
        if (!picked.offers.length) {
          context.log(picked.dateFiltered ? 'date_no_match' : picked.placeFiltered ? 'destination_no_match' : picked.hotelFiltered ? 'hotel_no_match' : picked.soldOut ? 'no_seats'
            : result.status === 'ok' ? 'no_match_filters' : 'no_offers_' + String(result.status || 'empty').replace(/[^a-z0-9_-]/gi, ''), {});
        } else if (picked.soldOut) {
          context.log('offers_sold_out', { recordCount: picked.offers.length });
        }
        return { offers: picked.offers.map(o => toAgentOffer(o, parameters, operator.search)) };
      }
    });
    service.markWorkerConnected(siteId, operator.adapter ? 'b2b' : 'samo');
    if (typeof service.markAuthStatus === 'function') service.markAuthStatus(siteId, hasCredentials(liveId) ? 'pending' : 'none');
    registered.push(siteId);
  });
  return registered;
}

module.exports = { registerLiveWorkers, selectOffers, toAgentOffer, destinationMatcher, liveParams, SITE_TO_LIVE };
