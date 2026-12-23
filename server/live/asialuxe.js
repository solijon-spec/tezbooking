'use strict';

/*
 * TezBooking — Asialuxe (b2b.asialuxe.uz) ulagichi: agentlik kabineti orqali tur paketlar (reys + mehmonxona).
 *
 * Asialuxe'da ochiq qidiruv yo'q — faqat agentlik logini bilan (.env: OPERATOR_ASIALUXE_LOGIN / _PASSWORD).
 * B2B saytning o'zi ishlatadigan API (api.asialuxe.app), hech qanday himoya chetlab o'tilmaydi:
 *   POST /v1/user/b2b-sign-in {phone_or_email, password}  -> Bearer token
 *   GET  /v2/location/airports?product=package  uchish shahri -> davlat -> shaharlar (location_id, aeroport kodi), 12 soat keshda
 *   GET  /v2/tour/directions                   charter yo'nalishlar (birinchi navbatda shular qidiriladi), 12 soat keshda
 *   POST /v2/tour/list                          paketlar (USD, eng arzoni birinchi); reys yuklanguncha "pending" — qayta so'raladi
 * Asialuxe dinamik paket tuzadi: aniq sana bilan qidiriladi (±kun oynasi yo'q), har shahar alohida so'rov (ko'pi bilan 2 ta).
 * Mehmonxona nomi berilsa: birinchi javobdagi mehmonxonalar ro'yxatidan (nom -> kod) kodlar olinib, filtr bilan qayta so'raladi.
 */

const { createSafeFetch } = require('./safe-http');
const { createAuth, authError } = require('./auth');
const { hotelMatcher, preferSameHotel } = require('./hotel-match');
const { mealCode } = require('./samo');
const { DESTINATIONS } = require('../../js/agent-parser.js');
const { cityMatcher } = require('../../js/cities.js');

const normName = (s) => ' ' + String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
// Kurort nomi ("Istanbul", "Antalyaga", "Стамбул") -> shu shaharni taniydigan nomlar ro'yxati
function cityAliases(city) {
  const typed = normName(city);
  const known = DESTINATIONS.find(([name, , aliases]) => [name].concat(aliases).some(a => {
    const x = normName(a).trim();
    return typed.includes(' ' + x + ' ') || (x.length >= 4 && typed.includes(' ' + x));
  }));
  return [...new Set((known ? [known[0]].concat(known[2]) : [city]).map(a => normName(a).trim()).filter(a => a.length >= 3))];
}

const API = 'https://api.asialuxe.app';
const SITE = 'https://b2b.asialuxe.uz';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Safari/537.36 TezBooking/1.0';
const TIMEOUT = Math.max(Number(process.env.LIVE_SLOW_TIMEOUT_MS) || 0, 150000);
const safeFetch = createSafeFetch({ timeoutMs: TIMEOUT, maxResponseBytes: 24 * 1024 * 1024 });
const MAX_CITIES = 2;           // tanlangan kurortga mos shaharlar (masalan Dubay: DXB + DWC)
const COUNTRY_CITIES = 4;
const RANGE_DAYS_MAX = 14;      // jo'nash oralig'i: ko'pi bilan shuncha kun (sayt va validation.js bilan bir xil)
const RANGE_RESERVE_MS = 15000; // oraliq: yangi kun so'rovi deadline'ga shuncha qolganda boshlanmaydi       // butun davlat: ko'pi bilan shuncha shahar (operatorga parallel yuklama cheklangan)
const DAY = 86400000;
const shiftIso = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const minutesOf = (hhmm) => { const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/); return m ? +m[1] * 60 + +m[2] : null; };
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
});
const headers = (extra) => Object.assign({ 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'ru', Origin: SITE, Referer: SITE + '/' }, extra);
const upstream = (status) => Object.assign(new Error('supplier request failed'), { code: 'LIVE_UPSTREAM_STATUS', status });

// ---------- Kirish ----------
async function logon(op, creds, signal, fetchImpl = safeFetch) {
  const r = await fetchImpl(API + '/v1/user/b2b-sign-in', {
    method: 'POST', signal, allowedOrigin: API, body: JSON.stringify({ phone_or_email: creds.login, password: creds.password }),
    headers: headers({ 'Content-Type': 'application/json' })
  });
  if (r.status >= 500) throw upstream(r.status);
  let answer = null;
  try { answer = JSON.parse(await r.text()); } catch (e) { answer = null; }
  const token = answer && answer.data && answer.data.token;
  if (!token || typeof token !== 'string') throw authError('LIVE_AUTH_FAILED');
  return token;
}

// Token uzoq yashaydi — 6 soat qayta ishlatiladi; 401 bo'lsa qayta kiriladi
const auth = createAuth({ logon, ttlMs: 6 * 3600000 });

async function call(op, method, path, body, signal, fetchImpl = safeFetch, retried = false) {
  const token = await auth.session(op, signal, { fetchImpl });
  if (!token) throw authError('LIVE_AUTH_REQUIRED');
  const r = await fetchImpl(API + path, {
    method, signal, allowedOrigin: API, body: body ? JSON.stringify(body) : undefined,
    headers: headers(Object.assign({ Authorization: 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}))
  });
  if (r.status === 401 && !retried) {
    auth.expire(op);
    return call(op, method, path, body, signal, fetchImpl, true);
  }
  if (r.status === 429) { await sleep(2000, signal); return call(op, method, path, body, signal, fetchImpl, retried); }
  if (r.status !== 200) throw upstream(r.status);
  try { return JSON.parse(await r.text()); } catch (e) { throw upstream(r.status); }
}

// ---------- Ma'lumotnomalar ----------
const cache = new Map();
async function cached(key, ttl, load) {
  const c = cache.get(key);
  if (c && Date.now() - c.at < ttl) return c.value;
  const value = await load();
  cache.set(key, { value, at: Date.now() });
  return value;
}

// Shu uchish shahridan shu davlatga qidiriladigan shaharlar: charter yo'nalishlar birinchi
async function citiesFor(op, from, country, signal, fetchImpl, city) {
  const [airports, directions] = await Promise.all([
    cached(op.id + '|airports', 12 * 3600000, async () => (await call(op, 'GET', '/v2/location/airports?product=package', null, signal, fetchImpl)).from || []),
    cached(op.id + '|directions', 12 * 3600000, async () => (await call(op, 'GET', '/v2/tour/directions', null, signal, fetchImpl)).directions || [])
  ]);
  let fromCity = null;
  airports.forEach(c => (c.cities || []).forEach(city => { if (String(city.code).toUpperCase() === from) fromCity = city; }));
  if (!fromCity) return { note: 'no_departure', cities: [] };
  const target = (fromCity.to || []).find(c => String(c.country).toUpperCase() === country);
  // charter: Asialuxe'ning shu shahardan shu kurortga charter yo'nalishi bor — u yerda Asialuxe kabineti charter reysli paketlarni
  // beradi (charter kalendari bo'yicha); boshqa kunlar uchun API muntazam/ulanishli reys bilan "dinamik" paket tuzadi (pastda)
  const charterCodes = new Set(directions.filter(d => String(d.depute).toUpperCase() === from && String(d.country).toUpperCase() === country)
    .map(d => String(d.arrive).toUpperCase()));
  const all = (target ? (target.cities || []).filter(c => c.location_id && /^[A-Z]{3}$/.test(String(c.code).toUpperCase())) : [])
    .map(c => Object.assign({}, c, { charter: charterCodes.has(String(c.code).toUpperCase()) }));
  if (!all.length) return { note: 'no_country', cities: [] };
  const charter = all.filter(c => c.charter);
  // Shahar (kurort) tanlangan bo'lsa (sayt filtri yoki agent topshirig'i: Istanbul, Antalya, Dubay) — faqat shu shahar,
  // boshqa shahar qo'shilmaydi (TezBooking filtri bilan bir xil). Asialuxe'da bunday shahar bo'lmasa — no_city.
  if (city) {
    const match = cityMatcher(city, country.toLowerCase());
    const wanted = match ? all.filter(c => match(c.name) || match(c.code)) : [];
    return wanted.length ? { note: '', cities: wanted.slice(0, MAX_CITIES) } : { note: 'no_city', cities: [] };
  }
  const ordered = [...new Set(charter.concat(all))];
  // Butun davlat — charter shaharlar birinchi, jami COUNTRY_CITIES tagacha (parallel). Oldin charter bo'lmasa faqat 2 ta shahar
  // olinardi va qolganlari (masalan Malayziya: Kuala-Lumpur olinib, Langkavi yo'q) jimgina tushib qolardi — natija "to'liq"
  // ko'rinardi. Endi kesilgan shaharlar bo'lsa natija "qisman" (truncated) va qaysi shaharlar so'ralmagani aytiladi.
  const picked = ordered.slice(0, COUNTRY_CITIES);
  return { note: '', cities: picked, skipped: ordered.slice(COUNTRY_CITIES).map(c => String(c.code).toUpperCase()), rest: ordered.slice(COUNTRY_CITIES) };
}

// "Yana yuklash" kursori (butun davlat qidiruvi, 1 soat): qaysi shaharda keyingi sahifa bor va qaysi shaharlar hali
// so'ralmagan. Har "Yana yuklash": davomi bor shaharlarning keyingi sahifasi + so'ralmaganlardan navbatdagi COUNTRY_CITIES tasi
// (1-sahifa). Shu tarzda chegaradan tashqaridagi shaharlar (masalan Vyetnamning 5-shahri) ham olib kelinadi, cheksiz emas.
const cursors = new Map();
const CURSOR_TTL = 3600000;

// Ikki sana (YYYY-MM-DD) orasidagi kunlar; noto'g'ri bo'lsa 0
function daysBetween(a, b) {
  const x = Date.parse(String(a || '').slice(0, 10) + 'T00:00:00Z'), y = Date.parse(String(b || '').slice(0, 10) + 'T00:00:00Z');
  const d = Math.round((y - x) / 86400000);
  return Number.isFinite(d) && d > 0 && d < 60 ? d : 0;
}
function plusDays(iso, n) {
  const t = Date.parse(String(iso || '').slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(t) ? new Date(t + n * 86400000).toISOString().slice(0, 10) : null;
}
// Mehmonxonaga kirish sanasi. Operator yozsa — o'sha. Aks holda reysdan: oxirgi borish segmentining qo'nish sanasi
// (arrival_date); u ham bo'lmasa — jo'nash kuni, tungi reysda (mehmonxona tunlari safar tunlaridan kam) ertasi kun.
// 2026-12-23 auditi: Asialuxe javobida check_in yo'q, barcha paketlarda "kirish -" chiqar, agent esa chiqish sanasini
// hisoblay olmasdi. Qidiruv sanasi kirish deb olinmaydi — faqat reys ma'lumotidan.
function checkInOf(room, h, first, last, tripNights, hotelNights) {
  const given = String(room.check_in || h.check_in || h.checkin || '').slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(given)) return given;
  const landed = String((last && (last.arrival_date || last.arrivalDate)) || '').slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(landed)) return landed;
  // Reysdan hisob faqat safar va mehmonxona tunlari ikkalasi ma'lum bo'lsa: qaytish segmenti yo'q paketda (23:40 da uchib
  // ertasi kuni qo'nadigan Langkavi kabi) qo'nish kuni noma'lum — kirish o'ylab topilmaydi.
  if (!first || !/^\d{4}-\d{2}-\d{2}/.test(String(first.departure_date || '')) || !(tripNights > 0) || !(hotelNights > 0)) return null;
  const lag = tripNights - hotelNights;
  return lag >= 0 && lag <= 2 ? plusDays(first.departure_date, lag) : null;
}

// ---------- Natijalar ----------
// cityName — qidirilgan shahar (Стамбул, Дубай): Asialuxe mehmonxona joyini tuman bilan yozadi (SULTANAHMET, FATIH),
// shahar nomi bo'lmasa kurort filtri ularni tashlab yuborardi
function parseHotels(op, j, q, cityName) {
  const flights = new Map(((j.flight && j.flight.offers) || []).map(f => [f.result_id, f]));
  const out = [];
  for (const h of j.hotels || []) {
   // Mehmonxonaning HAMMA xonalari (xona turi / ovqat) — har biri alohida paket. 2026-12-11 gacha faqat birinchi (eng arzon)
   // xona olinardi: qolgan xona va ovqat variantlari umuman ko'rinmasdi.
   (h.rooms || []).forEach((room, ri) => {
    // Narx: shu xonaning package_total; birinchi xonada yo'q bo'lsa — mehmonxona jami (h.total; operator uni eng arzon xona
    // bo'yicha beradi). Boshqa xonaga mehmonxona narxi qo'yilmaydi — narxsiz ("Narx mavjud emas").
    const price = Number(room.package_total || (ri === 0 ? h.total : 0));
    const priced = price > 0;
    // USD da so'raladi; boshqa valyutadagi narx olinmaydi. Narx yo'q bo'lsa — qator qoladi, price null ("Narx mavjud emas")
    if (!h.name || (priced && (room.currency || h.currency) !== 'USD')) return;
    const flight = h.flight && (flights.get(h.flight.result_id) || h.flight);
    const outbound = ((flight && flight.segments) || []).filter(s => !s.is_return);
    const first = outbound[0], last = outbound[outbound.length - 1];
    // Safar tunlari reysdan: borish kuni -> qaytish kuni (11.02 -> 18.02 = 7). Tungi reysda mehmonxona tunlari (h.nights)
    // bittaga kam bo'ladi (kirish 12.02, 6 tun) — u hotelNights ga yoziladi, paket tunlari so'rovdagidek qoladi.
    // 2026-12-23 gacha nights = h.nights edi: 7 tunlik so'rovga "6 tun" paket chiqib, agent/bot tunlar filtri uni tashlardi.
    const back = ((flight && flight.segments) || []).find(s => s.is_return);
    const tripNights = first && back ? daysBetween(first.departure_date, back.departure_date) : 0;
    const hn = Number(h.nights || room.nights) || 0;
    out.push({
      opId: op.id, hotelKey: String(h.id), hotel: String(h.name).trim(),
      stars: Math.min(5, Math.max(0, Math.round(Number(h.content && h.content.stars) || 0))),
      city: [...new Set([cityName].concat(String(h.city || '').split(',')).map(s => String(s || '').trim()).filter(Boolean))].join(', '),
      // Muntazam (GDS) reys: yo'nalish charter emas YOKI reys ulanishli (borishda 2+ segment). Narx eng arzon reys bilan olinadi
      // (cheapestFlight) — u charter kunlari bo'lmagan sanada ulanishli muntazam reys bo'lishi mumkin. 2026-12-22: Fukok 11-fevral
      // (charter yo'q kun) paketlari "charter" ko'rinib, operatorning charter kalendarida yo'q sana deb chalkashlik berdi.
      tour: (j.direction && j.direction.name) || '',
      gds: !!(j.direction && j.direction.channel && j.direction.channel !== 'charter') || outbound.length > 1,
      ...(outbound.length > 1 ? { stops: outbound.length - 1, via: outbound.slice(0, -1).map(s => String(s.arrival || '')).filter(Boolean).join(',') } : {}),
      dep: first ? minutesOf(first.departure_time) : null, depDate: first ? first.departure_date || null : null,
      fromCode: first ? String(first.departure || '') : '', toCode: last ? String(last.arrival || '') : '',
      // Mehmonxonaga kirish sanasi: operator yozsa — o'sha; aks holda reysdan (checkInOf). Qidiruv sanasi kirish deb olinmaydi.
      // searchDate — so'ralgan begin_date (date_mode: fixed): sana tasmasi va bron so'rovi uchun, kartada jo'nash deb yozilmaydi.
      checkIn: checkInOf(room, h, first, last, tripNights, hn), searchDate: q.date,
      // Tarkib: narx so'ralgan xona tarkibi (rooms: adult + child_age) uchun
      ...(q.adults ? { pax: q.adults + '+' + (q.childAges || []).slice(0, 4).length } : {}),
      nights: tripNights || hn || q.nights,
      ...(tripNights && hn && hn !== tripNights ? { hotelNights: hn } : {}),
      meal: mealCode(room.board || (room.boards || [])[0] || ''), mealRaw: room.board || '',
      room: String(room.name || '').trim(), roomKey: String(room.room_code || ''), mealKey: String(room.board_code || ''),
      // Paket kimligi: operator tanlagan reys (result_id) — boshqa reysli narx bu paket o'rniga qo'yilmaydi
      offerId: flight && flight.result_id ? String(flight.result_id) : '',
      // Narx — operatorning package_total summasi aynan (2026-12-08 gacha butun songa yaxlitlanardi).
      // Joy: javobda mehmonxona/reys mavjudligi yo'q — "joy bor" deb o'ylab topilmaydi, "so'rov bo'yicha" (operatorda tasdiqlanadi)
      price: priced ? Math.round(price * 100) / 100 : null, avail: 'req', seats: 'ok'
    });
   });
  }
  return out;
}

// Asialuxe har so'rovda "standart" reysni o'zi tanlaydi va u har safar har xil bo'lishi mumkin (2026-11-26 sinovi: Istanbul,
// bir xil so'rovga navbat bilan CENTRUM $673 yoki NEMO $824 — paket narxi $157 ga sakraydi). Shuning uchun barcha reyslar olinadi
// (/v2/tour/flights) va narx eng arzon borish-qaytish reysi bilan hisoblanadi — bir xil so'rovga bir xil, eng past narx.
async function cheapestFlight(op, body, signal, fetchImpl, deadline, directOnly = false) {
  const req = Object.assign({}, body);
  let flight = null;
  for (let i = 0; i < 5; i++) {
    const f = await call(op, 'POST', '/v2/tour/flights', req, signal, fetchImpl);
    if (f.flight && f.flight.offer_id) req.flight_offer_id = f.flight.offer_id;
    flight = f.flight || null;
    if (!f.pending && !(flight && flight.pending)) break;
    const wait = Math.min(10, Math.max(1, Number(f.poll_after) || 2)) * 1000;
    if (Date.now() + wait > deadline) break;
    await sleep(wait, signal);
  }
  // Charter yo'nalishda eng arzon reys faqat to'g'ridan-to'g'rilar ichidan (ulanishli muntazam reys charter paket o'rniga qo'yilmaydi)
  const legs = (o) => (o.segments || []).filter(s => !s.is_return).length;
  const offers = ((flight && flight.offers) || []).filter(o => o && o.result_id && Number(o.total) > 0 && (!o.flight_trip || o.flight_trip === 'rt')
    && (!directOnly || legs(o) <= 1));
  offers.sort((a, b) => Number(a.total) - Number(b.total));
  return offers[0] || null;
}

// Bitta shahar: javobda mehmonxonalar paydo bo'lguncha (reys yuklanayotganda "pending") qayta so'rash,
// so'ng narxni eng arzon reys bilan qayta hisoblash. flightId berilsa — o'sha reys bilan (mehmonxona filtri uchun qayta so'rov).
// Javob sahifalab keladi (pagination: page, last_page, has_more; 2026-11-27: Istanbul 12 × 30 = 332 mehmonxona).
// Oldin faqat 1-sahifaning 30 tasi olinardi. Endi sahifa 100 ta; keyingilari — "Operatordan yana yuklash" (q.page),
// o'sha reys bilan (preset) — narx 1-sahifadagidek bir xil reysdan hisoblanadi.
const PER_PAGE = 100;
const presets = new Map();
const PRESET_TTL = 30 * 60000;
async function listCity(op, q, city, filter, signal, fetchImpl, deadline, preset, pageNo = 1) {
  const body = {
    depute: q.fromCode, loc_id: Number(city.location_id), arrive: String(city.code).toUpperCase(),
    begin_date: q.date, end_date: shiftIso(q.date, q.nights), date_mode: 'fixed',
    rooms: [{ adult: q.adults, child_age: (q.childAges || []).slice(0, 4) }],
    platform: 'b2b_uz', cabin: 'Y', transfer: 'gr', flight_trip: 'rt', insurance: 'yes',
    wait_flights: true, page: pageNo, per_page: PER_PAGE, sort: 'price_asc'
  };
  if (filter) body.filter = filter;
  if (preset && preset.flightOfferId) body.flight_offer_id = preset.flightOfferId;
  if (preset && preset.flightId) body.flight_id = preset.flightId;
  let j = {};
  for (let i = 0; i < 8; i++) {
    j = await call(op, 'POST', '/v2/tour/list', body, signal, fetchImpl);
    if (j.flight && j.flight.offer_id) body.flight_offer_id = j.flight.offer_id;
    if (j.flight && j.flight.selected_id && !body.flight_id) body.flight_id = j.flight.selected_id;
    const pending = !!(j.pending || (j.flight && j.flight.pending));
    if ((j.hotels || []).length || !pending) break;
    const wait = Math.min(10, Math.max(1, Number(j.poll_after) || 2)) * 1000;
    if (Date.now() + wait > deadline) break;
    await sleep(wait, signal);
  }
  if (!preset && (j.hotels || []).length && body.flight_offer_id && Date.now() + 10000 < deadline) {
    try {
      const best = await cheapestFlight(op, body, signal, fetchImpl, deadline, !!city.charter);
      const selected = ((j.flight && j.flight.offers) || []).find(o => o.result_id === (j.flight && j.flight.selected_id));
      // Charter yo'nalishda operator tanlagan reys ulanishli bo'lsa — charter (to'g'ridan-to'g'ri) reysga, narxidan qat'i nazar
      const connecting = (o) => !!o && (o.segments || []).filter(x => !x.is_return).length > 1;
      if (best && best.result_id !== (selected && selected.result_id) && (!selected || Number(best.total) < Number(selected.total) || (city.charter && connecting(selected)))) {
        body.flight_id = best.result_id;
        const again = await call(op, 'POST', '/v2/tour/list', body, signal, fetchImpl);
        if ((again.hotels || []).length) j = again;
      }
    } catch (error) {
      if (error && /^LIVE_AUTH/.test(error.code || '')) throw error;   // reyslar ro'yxati olinmasa — standart reys narxi qoladi
    }
  }
  j.__flight = { flightId: body.flight_id || null, flightOfferId: body.flight_offer_id || null };
  return j;
}

// q = { country, date, nights, adults, childAges, from, window, hotel? }
async function search(op, q, { fetchImpl = safeFetch } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT);
  const deadline = Date.now() + TIMEOUT - 5000;
  try {
    const signal = ctl.signal;
    const fromCode = String(q.from || 'tas').toUpperCase();
    const found = await citiesFor(op, fromCode, String(q.country).toUpperCase(), signal, fetchImpl, q.city);
    const { note } = found;
    let { cities, skipped = [] } = found;
    if (!cities.length) return { offers: [], note };
    const qq = Object.assign({}, q, { fromCode });
    const matchHotel = q.hotel ? hotelMatcher(q.hotel) : null;
    const page = matchHotel ? 1 : Math.max(1, q.page || 1);
    // Butun davlat, "Yana yuklash": kursor bo'yicha — davomi bor shaharlar (keyingi sahifa) + navbatdagi so'ralmagan shaharlar
    const ckey = [op.authKey || op.id, fromCode, q.country, q.date, q.nights, q.adults, (q.childAges || []).join('.')].join('|');
    const country = !q.city && !matchHotel;
    let pageOf = () => page;
    let rest = found.rest || [];
    if (country && page > 1) {
      const cur = cursors.get(ckey);
      if (cur && Date.now() - cur.at < CURSOR_TTL) {
        const cont = cur.cities.filter(c => c.next);
        const fresh = cur.rest.slice(0, COUNTRY_CITIES);
        rest = cur.rest.slice(COUNTRY_CITIES);
        const byCode = new Map(cont.map(c => [c.code, c.next]));
        cities = cont.map(c => c.city).concat(fresh);
        pageOf = (city) => byCode.get(city.code) || 1;
        skipped = rest.map(c => String(c.code).toUpperCase());
      }
    }
    // Charter yo'nalishli shaharda charter reys yo'q kunda Asialuxe muntazam/ulanishli reys bilan paket tuzadi va o'z kabinetidagi
    // "Туры" bo'limida ham shuni sotadi (2026-12-23 tekshiruvi: Fukok 11-fevral, Air Astana Olmaota orqali). Shuning uchun
    // bunday paketlar ko'rsatiladi — GDS belgisi va "Olmaota orqali" yozuvi bilan (foydalanuvchi tanlovi, 2026-12-23).
    // Charter kuni esa narx charter (to'g'ridan-to'g'ri) reys bilan hisoblanadi (listCity: directOnly).
    const notCharter = 0;
    const own = (city, jj, qd) => parseHotels(op, jj, qd, city.name);
    // Bitta shahar, bitta kun (qd.date), sahifa pageNo
    const runCity = async (city, qd, pageNo) => {
      try {
        // Reys (preset) shahar va so'rov bo'yicha eslab qolinadi: keyingi sahifalar o'sha reys bilan
        const pkey = [op.id, fromCode, city.code, qd.date, q.nights, q.adults, (q.childAges || []).join('.')].join('|');
        const page = pageNo;
        if (page > 1) {
          let preset = presets.get(pkey);
          if (!preset || Date.now() - preset.at > PRESET_TTL) {
            const first = await listCity(op, qd, city, null, signal, fetchImpl, deadline);
            preset = { flight: first.__flight, at: Date.now() };
            presets.set(pkey, preset);
          }
          const jp = await listCity(op, qd, city, null, signal, fetchImpl, deadline, preset.flight, page);
          return { offers: own(city, jp, qd), more: !!(jp.pagination && jp.pagination.has_more) };
        }
        let j = await listCity(op, qd, city, null, signal, fetchImpl, deadline);
        if (!matchHotel) {
          presets.set(pkey, { flight: j.__flight, at: Date.now() });
          if (presets.size > 500) presets.delete(presets.keys().next().value);
          return { offers: own(city, j, qd), more: !!(j.pagination && j.pagination.has_more) };
        }
        if (matchHotel) {
          // Operator mehmonxona filtri mehmonxona kodini kutadi — kodlarni birinchi javobdagi ro'yxatdan (nom bo'yicha) olamiz
          const codes = ((j.filters && j.filters.hotel) || []).filter(h => h && h.code != null && matchHotel(h.name))
            .map(h => String(h.code)).slice(0, 20);
          const onPage = (j.hotels || []).filter(h => matchHotel(h.name));
          if (codes.length && onPage.length < codes.length) j = await listCity(op, qd, city, { hotel: codes }, signal, fetchImpl, deadline, j.__flight);
          else if (!codes.length && !onPage.length) return { offers: [], noHotel: true };
        }
        return { offers: own(city, j, qd) };
      } catch (error) {
        if (error && /^LIVE_AUTH/.test(error.code || '')) throw error;
        return { offers: [], error };
      }
    };
    // Jo'nash oralig'i (q.dateTo): Asialuxe faqat aniq sana (date_mode: fixed) bilan qidiradi — oraliqning HAR KUNI alohida
    // so'raladi (shahar bo'yicha 1-2 tadan parallel). 2026-12-22 gacha faqat birinchi kun olinardi: "10 dan 20 gacha" qidiruvida
    // qolgan kunlarning paketlari chiqmasdi. Vaqt yetmasa — qolgan kunlar so'ralmaydi, natija qisman.
    const today = new Date().toISOString().slice(0, 10);
    const rangeDays = [];
    if (q.dateTo && q.dateTo > q.date) {
      for (let d = q.date; d <= q.dateTo && rangeDays.length < RANGE_DAYS_MAX; d = shiftIso(d, 1)) if (d >= today) rangeDays.push(d);
    }
    const runRange = async (city) => {
      const out = { offers: [], done: 0, noHotel: 0, errors: 0, error: null, cut: false, more: false };
      let next = 0;
      const worker = async () => {
        while (next < rangeDays.length) {
          if (out.done && Date.now() > deadline - RANGE_RESERVE_MS) { out.cut = true; return; }
          const day = rangeDays[next++];
          const r = await runCity(city, Object.assign({}, qq, { date: day }), 1);
          out.done++;
          out.offers.push(...r.offers);
          if (r.more) out.more = true;
          if (r.noHotel) out.noHotel++;
          if (r.error) { out.errors++; out.error = r.error; }
        }
      };
      await Promise.all(Array.from({ length: cities.length > 2 ? 1 : 2 }, worker));
      if (out.errors && out.errors === out.done) return { offers: [], error: out.error };
      return { offers: out.offers, noHotel: out.done > 0 && out.noHotel === out.done,
        partialDays: out.cut || out.more || out.done < rangeDays.length, days: out.done };
    };
    const results = await Promise.all(cities.map(city => (rangeDays.length > 1 && pageOf(city) === 1
      ? runRange(city) : runCity(city, rangeDays.length === 1 ? Object.assign({}, qq, { date: rangeDays[0] }) : qq, pageOf(city)))));
    let offers = [].concat(...results.map(r => r.offers));
    if (matchHotel) offers = preferSameHotel(offers.filter(o => matchHotel(o.hotel)), q.hotel, o => o.hotel);
    // Natija qisman: oraliqning hamma kuni olinmagan (vaqt yetmadi yoki kunda yana sahifa bor), xato bergan shahar,
    // so'ralmagan shaharlar (COUNTRY_CITIES dan ortig'i)
    const partial = results.some(r => r.error || r.partialDays) || skipped.length > 0;
    const read = results.reduce((n, r) => n + (r.offers || []).length, 0) + notCharter;     // operator qaytargan (filtrlardan oldin)
    const drop = {};
    if (notCharter) drop.flight = notCharter;          // charter yo'nalishda charter bo'lmagan (ulanishli/muntazam) reysli paketlar
    if (matchHotel && read - notCharter - offers.length) drop.hotel = read - notCharter - offers.length;
    const stats = { pages: results.length, read, parsed: read, kept: offers.length,
      drop, cities: cities.map(c => String(c.code).toUpperCase()), skippedCities: skipped,
      ...(rangeDays.length > 1 ? { days: rangeDays.length } : {}) };
    if (!offers.length) {
      const failed = results.filter(r => r.error);
      if (failed.length === results.length) throw failed[0].error;     // hamma shahar xato — operator xatosi
      if (country) cursors.set(ckey, { at: Date.now(), rest, cities: cities.map((city, i) => ({ city, code: city.code, next: results[i].more ? pageOf(city) + 1 : 0 })) });
      const moreLeft = country && rest.length > 0;
      return { offers: [], note: results.every(r => r.noHotel) ? 'no_hotel' : 'empty', incomplete: partial, stats,
        more: moreLeft || undefined, next: moreLeft ? page + 1 : undefined };
    }
    // Kursor yangilanadi: davomi bor shaharlar keyingi sahifasi bilan, so'ralmaganlar navbati
    if (country) {
      cursors.set(ckey, { at: Date.now(), rest, cities: cities.map((city, i) => ({ city, code: city.code, next: results[i].more ? pageOf(city) + 1 : 0 })) });
      if (cursors.size > 500) cursors.delete(cursors.keys().next().value);
    }
    const more = results.some(r => r.more) || (country && rest.length > 0);
    return { offers, note: '', more, next: more ? page + 1 : undefined, cityApplied: !!q.city, incomplete: partial, stats };
  } finally { clearTimeout(timer); }
}

const authStatus = (id, env) => auth.status(id, env);
function resetAuth(id) { auth.reset(id); if (!id) cache.clear(); }

module.exports = { search, parseHotels, logon, authStatus, resetAuth, citiesFor, cityAliases, TIMEOUT, _call: call, _listCity: listCity };
