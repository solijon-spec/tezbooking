'use strict';
// op.transport (2026-12-17): samo qidiruvi agentlik brauzeri (kengaytma) orqali ishlashi — server tarmog'isiz, parolsiz.
// Kengaytma login qilingan sessiyada sahifani oladi; server o'zining tayyor o'qigichi bilan paketlarni ajratadi.
const test = require('node:test');
const assert = require('node:assert/strict');

const iso = (n) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ymd = (s) => s.replace(/-/g, '');
const dmy = (s) => s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4);
const D = (n) => iso(20 + n);

function rowHtml(x) {
  return `<tr class="price_info hotel_availability_Y checkIn-${ymd(x.checkIn)} nights-7 hnights-7 tourKey-7 spoKey-1 hotelKey-${x.hotelKey} roomKey-31 mealKey-9 adult-2 child-0">` +
    `<td class="arrival sortie">${dmy(x.dep)} 10:00</td><td class="tour">T</td><td class="link-hotel">${x.hotel} 4* (Стамбул)</td><td>7</td><td>BB</td><td>DBL</td>` +
    `<td class="td_price"><span data-cat-price="${x.price}" data-cat-currency="2" data-converted-price-number="${x.price}"></span></td>` +
    `<td><span class="fr_place_r Y"></span><span class="fr_place_l Y"></span></td></tr>`;
}
// Agentlik brauzeridagi login qilingan sessiya (fake): cookie brauzerda, server ko'rmaydi (getSetCookie: [])
function extensionTransport(rows, calls) {
  const SEARCH = 'https://op.example/search_tour';
  const resp = (body) => ({ ok: true, status: 200, url: SEARCH, text: async () => body, headers: { getSetCookie: () => [] } });
  return async (url, opts) => {
    calls.push({ url: String(url), cookie: opts && opts.headers && opts.headers.Cookie });
    const u = new URL(url, SEARCH);
    const action = u.searchParams.get('samo_action');
    if (!action) return resp('<select name="TOWNFROMINC"><option value="1">Ташкент</option></select><select name="STATEINC"><option value="17">Турция</option></select>');
    if (action === 'TOWNFROMINC') return resp("controls.STATEINC).addOptions( [{inc: '17', title: 'Турция'}] )");
    if (action === 'PRICES') {
      const beg = u.searchParams.get('CHECKIN_BEG'), p = +u.searchParams.get('PRICEPAGE');
      const all = rows.filter(r => ymd(r.checkIn) === beg).sort((a, b) => a.price - b.price);
      const slice = all.slice((p - 1) * 100, p * 100);
      const pager = all.length > p * 100 ? '<div class="pager"><span class="page" data-page="' + (p + 1) + '">' + (p + 1) + '</span></div>' : '';
      return resp('<table>' + slice.map(rowHtml).join('') + '</table>' + pager);
    }
    return resp('');
  };
}
// safeFetch'ni "portlaydigan" qilib qo'yamiz: transport yo'li server tarmog'iga umuman chiqmasligi kerak
function loadSamoNoNetwork() {
  const sh = require('../server/live/safe-http');
  const orig = sh.createSafeFetch;
  sh.createSafeFetch = () => () => { throw new Error('server network must not be used on the transport path'); };
  delete require.cache[require.resolve('../server/live/samo')];
  try { return require('../server/live/samo'); } finally { sh.createSafeFetch = orig; }
}

test('op.transport orqali qidiruv: kengaytma sessiyasidan olinadi, server tarmog\'i ishlatilmaydi, paketlar ajratiladi', async () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ hotel: 'H' + i, hotelKey: 100 + i, dep: D(0), checkIn: D(0), price: 1000 + i }));
  const calls = [];
  const samo = loadSamoNoNetwork();
  const op = { id: 'kompas', name: 'Kompas', search: 'https://op.example/search_tour', transport: extensionTransport(rows, calls) };
  const res = await samo.search(op, { country: 'tr', from: 'tas', date: D(0), nights: 7, adults: 2, childAges: [], window: 0 });
  assert.ok(res.offers.length >= 20, 'paketlar keldi');
  assert.ok(res.offers.every(o => o.price >= 1000));
  assert.ok(calls.some(c => /samo_action=PRICES/.test(c.url)), 'PRICES so\'rovi kengaytmaga yuborildi');
  assert.ok(calls.every(c => !c.cookie), 'server parol/cookie yubormaydi — cookie brauzerda');
});

test('op.transport: login formasi (kirish/CAPTCHA kerak) — qidiruv xato bilan to\'xtaydi, aylanib o\'tilmaydi', async () => {
  const calls = [];
  const samo = loadSamoNoNetwork();
  const SEARCH = 'https://op.example/search_tour';
  const transport = async (url) => {
    calls.push(String(url));
    // operator sessiya tugaganini bildiradi: qidiruv o'rniga login formasi
    return { ok: true, status: 200, url: SEARCH, text: async () => '<form id="loginForm"><input name="login"></form>', headers: { getSetCookie: () => [] } };
  };
  const op = { id: 'kompas', name: 'Kompas', search: SEARCH, transport };
  const res = await samo.search(op, { country: 'tr', from: 'tas', date: D(0), nights: 7, adults: 2, childAges: [], window: 0 }).catch(e => ({ error: e.code || e.message }));
  // Login formasi bo'lsa — jo'nash shaharlari topilmaydi → "no_departure" (odam brauzerda qayta kirishi kerak)
  assert.ok(res.error || res.note === 'no_departure', 'login/CAPTCHA holatida paket bermaydi');
});
