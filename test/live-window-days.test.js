'use strict';
// Ko'p sahifali qo'shni kunlar mexanikasi (sukut: 1 sahifa) — shu yo'lni yoqamiz
process.env.LIVE_MAX_PAGES = '6';
// Qo'shni kunlar (sayt "Sana bo'yicha eng arzon narx" tasmasi): operator qatorlarni sana bo'yicha tartiblab, 1-sahifani oldingi
// kunlar bilan to'ldirsa ham, keyingi kunlarning eng arzon paketlari olinishi kerak.
// 2026-12-05, Kompas, Maldiv 9–15 dek: 1-sahifa (100 qator) = 9-dek 46 + 10-dek 36 + 11-dek 18; 14-dekdagi $2316 tasmada "—" edi.
const test = require('node:test');
const assert = require('node:assert/strict');

const iso = (n) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ymd = (s) => s.replace(/-/g, '');
const fromYmd = (s) => (s.length === 8 ? s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8) : s.split('.').reverse().join('-'));

// Soxta SAMO operator: qatorlar sana bo'yicha, keyin narx bo'yicha tartiblangan; sahifada PAGE qator
function fakeOperator(byDay, PAGE) {
  const calls = [];
  const SEARCH = 'https://op.example/search_tour';
  const html = (s) => {
    const r = new Response(s, { status: 200, headers: { 'content-type': 'text/html' } });
    Object.defineProperty(r, 'url', { value: SEARCH });
    return r;
  };
  const row = (day, i, price) => `<tr class="price_info" data-checkin="${ymd(day)}" data-nights="7" data-hotel="${i}">` +
    `<td class="tour">MDV: Мале из Ташкента (GDS)</td><td class="link-hotel">Hotel ${day} ${i} (Huraa)</td><td>x</td><td>BB</td>` +
    `<td>DBL</td><td><span data-cat-price="${price}" data-cat-currency="2"></span></td></tr>`;
  async function fetchImpl(url) {
    const u = new URL(url, SEARCH);
    const action = u.searchParams.get('samo_action');
    if (!action) {
      return html('<select name="TOWNFROMINC"><option value="1">Ташкент</option></select>' +
        '<select name="STATEINC"><option value="5">Мальдивы</option></select>');
    }
    if (action === 'TOWNFROMINC') return html("controls.STATEINC).addOptions( [{inc: '5', title: 'Мальдивы'}] )");
    if (action === 'PRICES') {
      const beg = fromYmd(u.searchParams.get('CHECKIN_BEG')), end = fromYmd(u.searchParams.get('CHECKIN_END'));
      const p = +u.searchParams.get('PRICEPAGE');
      calls.push({ beg, end, p });
      const all = [];
      Object.keys(byDay).sort().forEach(day => {
        if (day < beg || day > end) return;
        byDay[day].slice().sort((a, b) => a - b).forEach((price, i) => all.push(row(day, i, price)));
      });
      const slice = all.slice((p - 1) * PAGE, p * PAGE);
      const more = all.length > p * PAGE;
      const pager = more ? `<div class="pager"><span class="page" data-page="${p + 1}">${p + 1}</span></div>` : '';
      return html('<table>' + slice.join('') + '</table>' + pager);
    }
    throw new Error('unexpected ' + url);
  }
  return { fetchImpl, calls, SEARCH };
}

function loadSamo(fetchImpl) {
  const sh = require('../server/live/safe-http');
  const orig = sh.createSafeFetch;
  sh.createSafeFetch = () => (url, opts) => fetchImpl(url, opts);
  delete require.cache[require.resolve('../server/live/samo')];
  try { return require('../server/live/samo'); } finally { sh.createSafeFetch = orig; }
}

test('window days: a day after a full first page is still fetched (Kompas, Maldives)', async () => {
  const D = (n) => iso(10 + n);              // tanlangan kun = D(0), oyna ±3
  const many = (n, from) => Array.from({ length: n }, (_, i) => from + i * 3);
  const byDay = {
    [D(-3)]: many(46, 2316), [D(-2)]: many(36, 2341), [D(-1)]: many(30, 2381),
    [D(0)]: many(150, 2349),
    [D(2)]: many(40, 2316), [D(3)]: many(20, 2204)
  };
  const op = fakeOperator(byDay, 100);
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'kompas-test', search: op.SEARCH },
    { country: 'mv', from: 'tas', date: D(0), nights: 7, adults: 2, childAges: [], window: 3 });
  const min = {};
  res.offers.forEach(o => { min[o.checkIn] = Math.min(min[o.checkIn] || Infinity, o.price); });
  assert.equal(min[D(-3)], 2316);
  assert.equal(min[D(-2)], 2341);
  assert.equal(min[D(-1)], 2381);
  assert.equal(min[D(0)], 2349);
  assert.equal(min[D(2)], 2316, 'day +2 cheapest is found (was missing)');
  assert.equal(min[D(3)], 2204, 'day +3 cheapest is found');
  assert.equal(min[D(1)], undefined);
  // Oldingi kunlar oralig'i: 1-sahifa to'la (46+36+18 = 100), oxirgi kun oraliq oxiri — qo'shimcha so'rov yo'q.
  // Keyingi kunlar: alohida so'rov. Tanlangan kun alohida (2 sahifa).
  const around = op.calls.filter(c => c.beg !== c.end || c.beg !== D(0));
  assert.deepEqual(around.map(c => [c.beg, c.end, c.p]).sort(), [[D(-3), D(-1), 1], [D(1), D(3), 1]].sort());
});

test('window days: a range that does not fit one page continues from the next day', async () => {
  const D = (n) => iso(10 + n);
  const many = (n, from) => Array.from({ length: n }, (_, i) => from + i);
  const byDay = { [D(0)]: many(10, 900), [D(1)]: many(60, 800), [D(2)]: many(60, 700), [D(3)]: many(5, 650) };
  const op = fakeOperator(byDay, 100);
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.search({ id: 'seq-test', search: op.SEARCH },
    { country: 'mv', from: 'tas', date: D(0), nights: 7, adults: 2, childAges: [], window: 3 });
  const days = new Set(res.offers.map(o => o.checkIn));
  assert.ok(days.has(D(1)) && days.has(D(2)) && days.has(D(3)), 'all three later days present');
  const later = op.calls.filter(c => c.beg > D(0)).map(c => [c.beg, c.end]);
  assert.deepEqual(later, [[D(1), D(3)], [D(3), D(3)]]);   // 1-sahifa: D+1 (60) + D+2 (40) → keyingisi D+3 dan
});

test('hotels only: the selected day is fetched on its own (was cut by the ±3 day first page), neighbours by range', async () => {
  const D = (n) => iso(10 + n);
  const many = (n, from) => Array.from({ length: n }, (_, i) => from + i);
  const byDay = { [D(-3)]: many(80, 500), [D(-2)]: many(40, 520), [D(0)]: many(30, 600), [D(2)]: many(10, 450) };
  const op = fakeOperator(byDay, 100);
  const samo = loadSamo(op.fetchImpl);
  const res = await samo.searchHotels({ id: 'hotel-test', search: op.SEARCH },
    { country: 'mv', date: D(0), nights: 7, adults: 2, childAges: [], window: 3 });
  const count = {};
  res.offers.forEach(o => { count[o.checkIn] = (count[o.checkIn] || 0) + 1; });
  assert.equal(count[D(0)], 30, 'all packages of the selected day');
  assert.equal(count[D(2)], 10);
  assert.ok(count[D(-3)] >= 1 && count[D(-2)] >= 1, 'both earlier days present');
});

test('window days: neighbour days go before the pricier pages of the selected day', async () => {
  const D = (n) => iso(10 + n);
  const many = (n, from) => Array.from({ length: n }, (_, i) => from + i);
  const byDay = { [D(-1)]: many(20, 1100), [D(0)]: many(350, 1200), [D(1)]: many(20, 1050) };
  const op = fakeOperator(byDay, 100);
  const samo = loadSamo(op.fetchImpl);
  await samo.search({ id: 'order-test', search: op.SEARCH },
    { country: 'mv', from: 'tas', date: D(0), nights: 7, adults: 2, childAges: [], window: 3 });
  const seq = op.calls.map(c => (c.beg === D(0) && c.end === D(0) ? 'day' + c.p : 'nb'));
  assert.equal(seq[0], 'day1');
  assert.deepEqual(seq.slice(1, 3), ['nb', 'nb'], 'both neighbour ranges right after page 1');
  assert.ok(seq.indexOf('day2') > 2, 'page 2 of the selected day only after them');
});

test('window days: when a later step fails (CAPTCHA / time), rows from earlier steps of the range are kept', async () => {
  const D = (n) => iso(10 + n);
  const many = (n, from) => Array.from({ length: n }, (_, i) => from + i);
  const byDay = { [D(0)]: many(10, 900), [D(1)]: many(60, 800), [D(2)]: many(60, 700), [D(3)]: many(5, 650) };
  const op = fakeOperator(byDay, 100);
  const failing = async (url, opts) => {
    const u = new URL(url, op.SEARCH);
    if (u.searchParams.get('samo_action') === 'PRICES' && u.searchParams.get('CHECKIN_BEG') === D(3).replace(/-/g, '')) {
      throw Object.assign(new Error('captcha'), { code: 'LIVE_VERIFICATION_REQUIRED' });
    }
    return op.fetchImpl(url, opts);
  };
  const samo = loadSamo(failing);
  const res = await samo.search({ id: 'partial-test', search: op.SEARCH },
    { country: 'mv', from: 'tas', date: D(0), nights: 7, adults: 2, childAges: [], window: 3 });
  const days = new Set(res.offers.map(o => o.checkIn));
  assert.ok(days.has(D(1)) && days.has(D(2)), 'the first page of the later range is kept (was thrown away)');
  assert.ok(days.has(D(0)));
});
