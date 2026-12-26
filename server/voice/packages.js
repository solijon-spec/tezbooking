/*
 * Ovozli agent uchun paket qidirish: TezBooking'ning jonli qidiruvi (server/live) -> mijozga aytsa bo'ladigan 4 tagacha variant.
 *
 *   - Narx — faqat MIJOZ narxi (netto + firma ustamasi, js/price.js). Netto, ustama va operator nomi agentga berilmaydi:
 *     model bilmagan narsasini telefonda aytib qo'ya olmaydi. Menejer uchun to'liq paket alohida (offers) qaytadi.
 *   - Saralash (kun, tunlar, yo'lovchi, shahar, mehmonxona) — agentlar bilan bitta qoida (owner/live-workers.js selectOffers).
 *   - Javob bermagan operatorlar yashirilmaydi: soni agentga aytiladi, u esa mijozga "hammasi shu" demaydi.
 */
'use strict';

const { selectOffers } = require('../owner/live-workers');
const { clientAmount, inDepartureRange, nightsSplit } = require('../../js/price.js');
const { findCity } = require('../../js/cities.js');
const { countryCode } = require('../../js/agent-parser.js');

const MAX_OPTIONS = 4;
const NEAR_DAYS = 3;                      // aynan so'ralgan kunga paket bo'lmasa, shuncha kun oldin va keyin qaraladi
const shift = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
const MEALS = { RO: 'ovqatsiz', BB: 'nonushta', HB: 'nonushta va kechki ovqat', FB: 'uch mahal ovqat', AI: "hammasi ichida (all inclusive)", UAI: 'ultra all inclusive' };
const MEAL_CODES = Object.keys(MEALS);
// Raqam va sana so'z bilan: model raqamni o'zi o'qiganda o'zbekchada adashishi va duduqlanishi mumkin
const ONES = ['', 'bir', 'ikki', 'uch', "to'rt", 'besh', 'olti', 'yetti', 'sakkiz', "to'qqiz"];
const TENS = ['', "o'n", 'yigirma', "o'ttiz", 'qirq', 'ellik', 'oltmish', 'yetmish', 'sakson', "to'qson"];
const MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
function inWords(n) {
  if (n >= 1000) return [inWords(Math.floor(n / 1000)), 'ming', inWords(n % 1000)].filter(Boolean).join(' ');
  return [n >= 100 && ONES[Math.floor(n / 100)] + ' yuz', TENS[Math.floor(n / 10) % 10], ONES[n % 10]].filter(Boolean).join(' ');
}
function dayInWords(date) {
  const [, m, d] = String(date || '').match(/^\d{4}-(\d{2})-(\d{2})/) || [];
  if (!MONTHS[m - 1]) return null;
  const w = inWords(Number(d));
  return w + (/[aeiou]$/.test(w) ? 'nchi ' : 'inchi ') + MONTHS[m - 1];
}
const hhmm = (m) => String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const int = (v, min, max, fallback) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= min && n <= max ? n : fallback; };
const text = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
// Yoshlar massiv yoki matn bo'lib keladi: telefon dasturi (AVA) massiv yubora olmaydi, "5,9" yuboradi. Raqamsiz matn — xato
const ages = (v) => (Array.isArray(v) ? v : !String(v || '').trim() ? [] : String(v).match(/\d+/g) || [NaN]);

// Modelning argumentlari -> tekshirilgan mezon. Xato bo'lsa { error, ask } — model shuni mijozdan so'raydi.
function cleanArgs(args) {
  const a = args && typeof args === 'object' ? args : {};
  const country = countryCode(a.country);
  if (!country) return { error: 'unknown_country', ask: "Bu davlat bo'yicha paketlarimiz yo'q yoki davlat aniq emas. Davlatni aniqlashtir." };
  const date = text(a.date, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'no_date', ask: "Jo'nash sanasini aniqlashtir (kun va oy)." };
  const adults = int(a.adults, 1, 8, null);
  if (!adults) return { error: 'no_adults', ask: 'Nechta katta odam borishini so\'ra (8 tagacha).' };
  const childAges = ages(a.children_ages).map(x => int(x, 0, 17, null));
  if (childAges.length > 4 || childAges.includes(null)) return { error: 'bad_children', ask: "Bolalar yoshini aniqlashtir (0–17, 4 tagacha bola)." };
  const nights = int(a.nights, 1, 30, null);
  if (!nights) return { error: 'no_nights', ask: 'Necha kecha qolishini so\'ra.' };
  const c = {
    kind: a.kind === 'hotel' ? 'hotels' : 'tours', country, date, nights, adults, childAges,
    dateTo: /^\d{4}-\d{2}-\d{2}$/.test(a.date_to || '') && a.date_to > date ? a.date_to : '',
    // Ro'yxatda yo'q joy nomi filtrga aylanmaydi (natijani asossiz bo'shatib qo'ymasin) — unknownCity sifatida agentga aytiladi
    city: '', unknownCity: '', hotel: text(a.hotel, 80).replace(/[^\p{L}\p{N} &'’.,()-]+/gu, ' ').trim(),
    stars: int(a.min_stars, 1, 5, null), meal: MEAL_CODES.includes(a.meal) ? a.meal : null,
    budget: int(a.budget_usd, 50, 100000, null)
  };
  const place = text(a.city, 60);
  if (place && countryCode(place) !== country) {
    const known = findCity(place, country);
    if (known && known.country === country) c.city = known.id; else c.unknownCity = place;
  }
  return { criteria: c };
}

function liveParams(c) {
  const p = { country: c.country, date: c.date, nights: String(c.nights), adults: String(c.adults), window: '0' };
  if (c.kind === 'tours') {
    p.from = 'tas';
    if (c.dateTo) p.dateTo = c.dateTo;
    if (c.hotel) p.hotel = c.hotel;
    if (c.city) p.city = c.city;
  }
  if (c.childAges.length) p.children = c.childAges.join(',');
  return p;
}

// Tanlov: har mehmonxonadan eng arzoni; har yulduz darajasining eng arzoni, joy qolsa — keyingi arzonlari. Shunda mijoz
// "3 yulduz — 1 500, 5 yulduz — 2 100" kabi haqiqiy tanlov eshitadi, bir xil arzon hostellar ro'yxatini emas.
function pickOptions(list) {
  const best = new Map();
  list.forEach(o => {
    const k = o.hotel.toLowerCase(), b = best.get(k);
    const better = !b || (o.sure !== b.sure ? o.sure : o.client < b.client);
    if (better) best.set(k, o);
  });
  const sorted = [...best.values()].sort((a, b) => Number(b.sure) - Number(a.sure) || a.client - b.client);
  const picked = [], levels = new Set();
  sorted.forEach(o => { const s = o.stars || 0; if (s >= 3 && !levels.has(s) && picked.length < MAX_OPTIONS) { levels.add(s); picked.push(o); } });
  sorted.forEach(o => { if (picked.length < MAX_OPTIONS && !picked.includes(o)) picked.push(o); });
  return { hotels: sorted.length, picked: picked.sort((a, b) => a.client - b.client) };
}

// data — live.searchWithin javobi. Natija: result (modelga), offers (menejer/lead uchun, id -> paket), operators (panel uchun)
// pick — qaysi paketlar aytilishi (sukut: mijoz uchun har yulduz darajasidan; egasiga — eng arzonlari, owner.js)
function toOptions(data, c, { markup, rate = 0, nextId, pick = pickOptions }) {
  const params = {
    country: c.country, nights: c.nights, adults: c.adults, childrenAges: c.childAges,
    destination: c.city || null, hotelName: c.hotel || null, mealPlan: c.meal, hotelStars: c.stars
  };
  const applied = new Set(data.operators.filter(o => o.cityApplied).map(o => o.id));
  const day = data.offers.filter(o => c.kind === 'hotels' ? !o.checkIn || o.checkIn === c.date : inDepartureRange(o, c.date, c.dateTo));
  const limit = day.length || 1;
  const waiting = data.operators.filter(o => o.status === 'pending').length;
  // Shaharni operatorning o'zi filtrlagan bo'lsa nom bo'yicha qayta saralanmaydi (selectOffers izohiga qarang)
  const match = (p) => [true, false].flatMap(cityApplied => selectOffers(day.filter(o => applied.has(o.opId) === cityApplied), p, { limit, cityApplied }).offers)
    .map(o => Object.assign({}, o, { client: clientAmount(o, markup).amount, sure: o.avail === 'ok' || o.avail === 'few' }));
  let usable = match(params), unmet = '';
  // Hamma javob berdi, lekin ovqat yoki yulduz sharti hammasini tashladi: "yo'q" deyish o'rniga eng yaqini, farqi bilan
  if (!usable.length && !waiting) {
    for (const [drop, name] of [[{ mealPlan: null }, 'ovqat turi'], [{ hotelStars: null }, 'yulduz'], [{ mealPlan: null, hotelStars: null }, 'ovqat turi va yulduz']]) {
      if (Object.keys(drop).every(k => params[k]) && (usable = match(Object.assign({}, params, drop))).length) { unmet = name; break; }
    }
  }
  const inBudget = c.budget ? usable.filter(o => o.client <= c.budget) : usable;
  const over = c.budget && !inBudget.length && usable.length > 0;
  const { hotels, picked } = pick(over ? usable : inBudget);

  const silent = data.operators.filter(o => o.status === 'error' || o.status === 'busy').length;
  const answered = data.operators.length - waiting - silent;
  const offers = [];
  const packages = picked.map(o => {
    const id = nextId();
    const split = nightsSplit(o, c.nights);
    offers.push({ id, opId: o.opId, hotel: o.hotel, stars: o.stars || null, city: o.city || '', depDate: o.depDate || null, checkIn: o.checkIn || null,
      nights: o.nights || c.nights, meal: o.mealRaw || o.meal || '', mealCode: o.meal || '', dep: typeof o.dep === 'number' ? hhmm(o.dep) : '', room: o.room || '', net: o.price, client: o.client, avail: o.avail, gds: !!o.gds, offerId: o.offerId || o.tourKey || null });
    const p = {
      id, hotel: o.hotel, stars: o.stars || null, place: o.city || null,
      departure: c.kind === 'hotels' ? null : [o.depDate || o.checkIn, typeof o.dep === 'number' ? hhmm(o.dep) : 'vaqti bronda aniqlanadi'].filter(Boolean).join(' '),
      check_in: o.checkIn || null, nights: split ? split.total + ' kecha (mehmonxonada ' + split.hotel + ')' : (o.nights || c.nights) + ' kecha',
      meal: MEALS[o.meal] || o.mealRaw || 'nomaʼlum', room: o.room || null,
      price_total_usd: o.client, say_price: inWords(Math.round(o.client)) + ' dollar', say_departure: dayInWords(o.depDate || o.checkIn), price_for: c.adults + ' katta' + (c.childAges.length ? ' + ' + c.childAges.length + ' bola' : '') + ', hammasi uchun jami',
      seats: o.sure ? 'joy bor' : "so'rov bo'yicha: joyni operator tasdiqlaydi",
      flight: c.kind === 'hotels' ? (o.withFlight ? 'narxga aviachipta ham kirgan' : 'narx faqat mehmonxona uchun') : 'narxga aviachipta kirgan'
    };
    if (rate > 0) p.price_total_som = Math.round(o.client * rate / 10000) * 10000;
    if (o.stale) p.warning = 'eski narx, menejer qayta tekshiradi';
    return p;
  });

  let status = 'found', note = 'Faqat shu paketlarni va shu narxlarni ayt. Yakuniy narx va joyni menejer bron paytida tasdiqlaydi.';
  if (over) { status = 'over_budget'; note = (unmet ? 'Mijoz aytgan ' + unmet + " bo'yicha ham paket yo'q. " : '') + "Byudjetga sig'adigan paket yo'q. Eng yaqinlari berildi: farqini ochiq ayt, sana yoki kechani o'zgartirishni taklif qil."; }
  else if (unmet) { status = 'close_match'; note = 'Mijoz aytgan ' + unmet + " bo'yicha paket yo'q. Bular qolgan shartlarga mos: farqini avval ochiq ayt. Faqat shu paketlar va narxlarni ayt."; }
  else if (!packages.length && waiting) { status = 'still_searching'; note = "Operatorlar hali javob bermadi. Mijozga hali qidirayotganingni ayt va 10-15 soniyadan keyin xuddi shu parametrlar bilan qayta chaqir. Paket yoki narx aytma."; }
  else if (!packages.length && !answered) { status = 'unavailable'; note = "Hozir operatorlar javob bermayapti. Paket yo'q dema: menejer tekshirib qo'ng'iroq qilishini ayt va leadni saqla."; }
  else if (!packages.length) { status = 'nothing_found'; note = "Bu shartlar bilan paket topilmadi. Boshqa sana (date va date_to bilan bir necha kun), kecha soni yoki shaharni taklif qil."; }
  const result = { status, packages, hotels_found: hotels, operators_answered: answered, operators_not_answered: silent + waiting, note };
  if (packages.length && silent + waiting) result.note += " Ba'zi operatorlar javob bermadi: \"boshqa variant yo'q\" dema.";
  if (c.unknownCity) result.note += ' "' + c.unknownCity + '" joyi ro\'yxatda topilmadi, natija butun davlat bo\'yicha.';
  return { result, offers, operators: data.operators.map(o => ({ id: o.id, status: o.status, error: o.error || null, count: o.count || 0 })) };
}

async function searchPackages({ live, agencyContext, args, markup, rate, nextId, waitMs, pick }) {
  const { criteria, error, ask } = cleanArgs(args);
  if (error) return { result: { status: 'need_details', error, note: ask }, offers: [], operators: [], criteria: null };
  const params = liveParams(criteria);
  try { live.checkQuery(criteria.kind, params); }
  catch (e) {
    return { result: { status: 'need_details', error: 'bad_query', note: "Sana o'tib ketgan yoki juda uzoq (365 kun va 14 kunlik oraliqdan oshmasin). Sanani mijozdan aniqlashtir." }, offers: [], operators: [], criteria };
  }
  const find = async (c) => toOptions(await live.searchWithin(c.kind, liveParams(c), { agency: agencyContext, waitMs }), c, { markup, rate, nextId, pick });
  const exact = await find(criteria);
  if (exact.result.status !== 'nothing_found' || criteria.kind !== 'tours' || criteria.dateTo) return Object.assign(exact, { criteria });
  // Aynan shu kunga hech narsa yo'q: agent "boshqa kun qarayinmi?" deb qayta so'ramasin, yaqin kunlar shu yerda qaraladi
  const near = Object.assign({}, criteria, { date: shift(criteria.date, -NEAR_DAYS), dateTo: shift(criteria.date, NEAR_DAYS) });
  try { live.checkQuery(near.kind, liveParams(near)); } catch (e) { near.date = criteria.date; }      // boshi o'tib ketgan kunga tushsa
  const wide = await find(near).catch(() => exact);
  if (wide.result.packages.length) {
    wide.result.status = 'nearby_dates';
    wide.result.note = "Aynan so'ralgan kunga paket yo'q, bular " + NEAR_DAYS + " kungacha yaqin kunlarda: jo'nash kuni boshqaligini avval ochiq ayt. " + wide.result.note;
  } else if (wide.result.status === 'nothing_found') wide.result.note = 'Yaqin ' + NEAR_DAYS + " kun ham qaraldi. " + wide.result.note;
  return Object.assign(wide, { criteria });
}

module.exports = { inWords, dayInWords, searchPackages, toOptions, cleanArgs, MEAL_CODES, MAX_OPTIONS };
