'use strict';
// 2026-12-22: SAMO qidiruvi operator saytining sukut filtrlari bilan (FREIGHT=1 "есть места на рейсы",
// FILTER=1 "нет остановки продажи") — reysda joyi yo'q yoki sotuvi yopiq turlar kelmasin (FUN&SUN Vyetnam 11-fevral).
const test = require('node:test');
const assert = require('node:assert/strict');

const iso = (n) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

function fakeSamo() {
  const prices = [];
  const SEARCH = 'https://op.example/search_tour';
  const html = (s) => { const r = new Response(s, { status: 200, headers: { 'content-type': 'text/html' } }); Object.defineProperty(r, 'url', { value: SEARCH }); return r; };
  async function fetchImpl(url) {
    const u = new URL(url, SEARCH);
    const action = u.searchParams.get('samo_action');
    if (!action) return html('<select name="TOWNFROMINC"><option value="1">Ташкент</option></select>');
    if (action === 'TOWNFROMINC') return html("controls.STATEINC).addOptions( [{inc: '8', title: 'Вьетнам'}] )");
    if (action === 'STATEINC') return html('controls.TOWNS).x(\'\')\ncontrols.END');
    if (action === 'PRICES') { prices.push(u.searchParams); return html('<table></table>'); }
    throw new Error('unexpected ' + action);
  }
  return { fetchImpl, prices, SEARCH };
}
function loadSamo(fetchImpl) {
  const sh = require('../server/live/safe-http');
  const orig = sh.createSafeFetch;
  sh.createSafeFetch = () => (url, opts) => fetchImpl(url, opts);
  delete require.cache[require.resolve('../server/live/samo')];
  try { return require('../server/live/samo'); } finally { sh.createSafeFetch = orig; }
}

for (const [name, extra] of [['bitta kun', {}], ['sanalar oralig\'i', { dateTo: iso(25) }]]) {
  test('SAMO PRICES operator saytidagi kabi: faqat reysda joyi bor va sotuvi ochiq turlar (' + name + ')', async () => {
    const op = fakeSamo();
    const samo = loadSamo(op.fetchImpl);
    await samo.search({ id: 'fstravel', search: op.SEARCH }, Object.assign({ country: 'vn', from: 'tas', date: iso(20), nights: 7, adults: 2, childAges: [], window: 0 }, extra));
    assert.ok(op.prices.length > 0, 'PRICES so\'raldi');
    for (const p of op.prices) {
      assert.equal(p.get('FREIGHT'), '1', 'есть места на рейсы');
      assert.equal(p.get('FILTER'), '1', 'нет остановки продажи');
    }
  });
}
