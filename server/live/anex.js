'use strict';

/*
 * ANEX Tour — anextour.ru saytining ochiq (loginsiz) qidiruvi. SUKUT BO'YICHA O'CHIQ: .env da LIVE_ANEX=1 bo'lsagina so'raladi.
 *
 * Nega o'chiq (2026-12-11):
 *   - bu hujjatlashtirilmagan API: operator uni istalgan payt o'zgartirishi yoki yopishi mumkin, ruxsat so'ralmagan;
 *   - narx — saytning chakana (SEARCH_MODE=b2c) narxi, agentlik kabinetidagi netto narx emas: firma ustamasi chakana narx
 *     ustiga qo'shiladi;
 *   - valyuta: qatorlar currencyInc=3 bilan keladi (SAMO'da 3 — EUR, 2 — USD). additional_price hamma qatorda price × bir xil
 *     koeffitsient — dollardagi summa deb olinadi. Bu taxmin operator kabineti bilan solishtirilmagan.
 *
 * Bitta qidiruv — bitta so'rov (har mehmonxonadan eng arzon paket); qolgani "yana yuklash" bilan.
 */

const { createSafeFetch } = require('./safe-http');
const { mealCode, GDS_RE, derivedDep } = require('./samo');
const { hotelMatcher } = require('./hotel-match');

const ORIGIN = 'https://api.anextour.ru';
const META_MS = 6 * 3600000;
const safeFetch = createSafeFetch();
const FROM_NAMES = { tas: 'tashkent', skd: 'samarkand', bhk: 'buxoro', ugc: 'urgench', feg: 'fergana', azn: 'andijan', tmj: 'termez' };
const meta = new Map();      // yo'l -> { at, data }

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();
const cents = (n) => Math.round(n * 100) / 100;
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const ymd = (iso) => iso.replace(/-/g, '');

async function getJson(path, fetchImpl) {
  const response = await (fetchImpl || safeFetch)(ORIGIN + path, { allowedOrigin: ORIGIN, headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch (e) { /* pastda xato */ }
  if (response.status !== 200 || data === null) {
    throw Object.assign(new Error('anex request failed'), { status: response.status, code: response.status === 400 ? 'LIVE_SUPPLIER_REJECTED' : 'LIVE_BAD_RESPONSE' });
  }
  return data;
}
async function cached(path, fetchImpl, now) {
  const hit = !fetchImpl && meta.get(path);
  if (hit && now - hit.at < META_MS) return hit.data;
  const data = await getJson(path, fetchImpl);
  if (!fetchImpl) meta.set(path, { at: now, data });
  return data;
}

// Dollardagi narx va operatorning asl summasi (USD bo'lmasa)
function priceOf(row) {
  const price = Number(row.price);
  if (!(price > 0)) return { price: null };
  if (row.currencyInc === 2) return { price: cents(price) };
  const usd = Number(row.additional_price);
  if (row.currencyInc === 3 && usd > price) return { price: cents(usd), opPrice: cents(price), opCurrency: 'EUR' };
  return { price: null };          // valyutasi noma'lum — taxminiy narx ko'rsatilmaydi
}

function parseRows(op, data) {
  const rows = [].concat(...(Array.isArray(data) ? data : []).map(group => (group && group.prices) || []));
  return rows.filter(r => r && r.hotelName && /^\d{4}-\d{2}-\d{2}/.test(r.checkIn || '')).map(r => {
    const mealRaw = String(r.mealName || '');
    const tour = String(r.tourName || '');
    const stopped = !!(r.stopSaleHotel || r.stopSaleRoom || r.stopSaleMeal || r.stopSaleHtPlace || r.stopSaleSpog || r.enable === false);
    return Object.assign({
      opId: op.id, hotelKey: String(r.hotelInc || ''), hotel: String(r.hotelName).replace(/\.+$/, '').trim(),
      stars: Math.min(5, parseInt(r.starName, 10) || 0), city: String(r.townName || r.hotelTownName || ''),
      tour, gds: GDS_RE.test(tour) || /\bGDS\b/.test(String(r.fullNumber || '')) || /regular/i.test(tour),
      // Reys sanasi javobda yo'q; "6+1" (tur tunlari = mehmonxona tunlari + 1) — tunda uchadi, jo'nash = kirish − 1 (samo.js bilan bir xil)
      dep: null, depDate: derivedDep(r.checkIn.slice(0, 10).replace(/-/g, ''), r.nights, r.hNights),
      ...(derivedDep(r.checkIn.slice(0, 10).replace(/-/g, ''), r.nights, r.hNights) ? { depDerived: true } : {}),
      checkIn: r.checkIn.slice(0, 10), nights: Number(r.nights), hotelNights: Number(r.hNights) || null,
      tariff: String(r.spog || ''), meal: mealCode(mealRaw), mealRaw, room: String(r.roomName || ''),
      avail: stopped ? 'stop' : 'req'          // joy holati bu javobdan aniq emas — "so'rov bo'yicha"
    }, priceOf(r));
  });
}

async function search(op, q, { fetchImpl, now = Date.now() } = {}) {
  // Bolalar yoshini bu so'rovda qanday yuborish tekshirilmagan — kattalar narxi bolali oilaga ko'rsatilmaydi
  if ((q.childAges || []).length) return { offers: [], note: 'no_page' };
  if (!FROM_NAMES[q.from || 'tas']) return { offers: [], note: 'no_departure' };
  const towns = await cached('/samo/searchtour/TownFroms?SEARCH_MODE=b2c', fetchImpl, now);
  const town = (towns || []).find(t => norm(t.stateFromNameAlt) === 'uzbekistan' && norm(t.nameAlt) === FROM_NAMES[q.from || 'tas']);
  if (!town) return { offers: [], note: 'no_departure' };
  const states = await cached('/samo/searchtour/States?TOWNFROMINC=' + town.id, fetchImpl, now);
  const state = (states || []).find(s => String(s.stateISO || '').toLowerCase() === q.country);
  if (!state) return { offers: [], note: 'no_country' };

  const tomorrow = addDays(new Date(now).toISOString().slice(0, 10), 1);
  const w = Number(q.window) || 0;
  const first = addDays(q.date, -w);
  const begin = first < tomorrow ? tomorrow : first;
  let end = q.dateTo && q.dateTo > addDays(q.date, w) ? q.dateTo : addDays(q.date, w);
  if (end < begin) end = begin;
  const page = Number(q.page) || 1;
  const params = new URLSearchParams({
    SEARCH_MODE: 'b2c', SEARCH_TYPE: 'PACKET_TOUR', TOWNFROM: FROM_NAMES[q.from || 'tas'], STATE: String(state.id),
    CHECKIN_BEG: ymd(begin), CHECKIN_END: ymd(end), NIGHTMIN: String(q.nights), NIGHTMAX: String(q.nightsTo || q.nights),
    ADULT: String(q.adults), CHILD: '0', FILTER: '1', FREIGHT: '1', CHARTER: 'True', REGULAR: 'True', PRICE_PAGE: String(page),
    RECONPAGE: '5', SORT_TYPE: '0', THE_BEST_AT_TOP: 'True', PARTITION_PRICE: '0', COSTMIN: '', COSTMAX: '', CURRENCY: '2'
  });
  const data = await getJson('/search?' + params, fetchImpl);
  let offers = parseRows(op, data);
  if (q.hotel) { const match = hotelMatcher(q.hotel); if (match) offers = offers.filter(o => match(o.hotel)); }
  const pages = Math.max(0, ...[].concat(...(Array.isArray(data) ? data : []).map(g => ((g && g.prices) || []).map(r => Number(r.pages) || 0))));
  return Object.assign({ offers }, pages > page ? { more: true, next: page + 1 } : {});
}

module.exports = { search, parseRows, authStatus: () => null, resetAuth: () => {} };
