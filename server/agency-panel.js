/*
 * TezBooking — tur firma admin paneli API'si (sahifa: /admin → kabinet.html, js/kabinet.js).
 * Firma o'z login/paroli bilan kiradi (server/accounts.js, cookie tb_agency). Bu yerda — faqat firmaning o'ziga tegishli:
 *
 *   GET  /api/agency/panel                 bot nomi (Telegram ulash uchun), to'lov rejimi
 *   GET  /api/agency/operators             ulangan operatorlar (parolsiz) + ulash mumkin bo'lgan operatorlar katalogi
 *   POST /api/agency/operators/connect     { operatorId, login, password }  saqlaydi va operator saytida bir marta tekshiradi
 *   POST /api/agency/operators/check       { operatorId }
 *   POST /api/agency/operators/disconnect  { operatorId }
 *
 * Tarif, to'lov, ustama, parol, Telegram kodi — server/accounts.js dagi mavjud /api/agency/* marshrutlari.
 * Parol hech qachon javobga qaytmaydi. Operator saytida tekshirish firmaga 10 daqiqada CHECKS_PER_WINDOW tagacha
 * (ko'p noto'g'ri urinish operator tomonida hisobni bloklashi mumkin).
 */
'use strict';

const CHECKS_PER_WINDOW = 8;
const CHECK_WINDOW_MS = 10 * 60000;

function createAgencyPanelApi({ accounts, operators, sendJson, readBody, bot = () => '', paymentMode = 'manual', now = Date.now }) {
  const checks = new Map();   // firma -> [vaqtlar]

  async function jsonBody(req) {
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) return null;
    try { return JSON.parse(await readBody(req)); } catch (e) { return null; }
  }
  function tooManyChecks(agencyId) {
    const t = now();
    const list = (checks.get(agencyId) || []).filter(x => t - x < CHECK_WINDOW_MS);
    checks.set(agencyId, list);
    if (list.length >= CHECKS_PER_WINDOW) return true;
    list.push(t);
    return false;
  }
  // Firma tanlashi mumkin bo'lgan operatorlar: yoqilgan, nomi va avtomatik qidiruvga ulanadimi
  const catalogView = () => (operators ? operators.catalog() : [])
    .filter(op => op.enabled)
    .map(op => ({ id: op.id, name: op.name, site: op.site, searchable: !!op.searchable }));

  const handles = (pathname) => pathname === '/api/agency/panel' || pathname === '/api/agency/operators' || pathname.startsWith('/api/agency/operators/');

  async function handle(req, res, pathname) {
    const agency = accounts.agencyOf(req);
    if (!agency) return sendJson(res, 401, { error: 'login_required' });

    if (pathname === '/api/agency/panel') {
      return sendJson(res, 200, { bot: bot() || '', paymentMode, operatorsEnabled: !!operators });
    }
    if (pathname === '/api/agency/operators' && req.method === 'GET') {
      return sendJson(res, 200, {
        connections: operators ? operators.connections(agency.id) : [],
        catalog: catalogView(), active: accounts.isActive(agency)
      });
    }
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method' });
    if (!operators) return sendJson(res, 503, { error: 'operators_disabled' });
    const body = await jsonBody(req);
    if (!body) return sendJson(res, 400, { error: 'bad_request' });
    const opId = typeof body.operatorId === 'string' ? body.operatorId : '';
    const route = pathname.slice('/api/agency/operators'.length);

    if (route === '/connect') {
      const r = operators.connect(agency.id, opId, body.login, body.password);
      if (r.error) return sendJson(res, 400, { error: r.error });
      // Saqlangach darhol tekshiriladi (avtomatik qidiruvi bor operatorlarda); limit tugagan bo'lsa — keyinroq "Tekshirish"
      if (!r.connection.searchable) return sendJson(res, 200, { connection: r.connection, checked: false });
      if (tooManyChecks(agency.id)) return sendJson(res, 200, { connection: r.connection, checked: false, error: 'too_many_checks' });
      return sendJson(res, 200, { connection: await operators.check(agency.id, opId), checked: true });
    }
    if (route === '/check') {
      if (tooManyChecks(agency.id)) return sendJson(res, 429, { error: 'too_many_checks' });
      const c = await operators.check(agency.id, opId);
      return c ? sendJson(res, 200, { connection: c, checked: true }) : sendJson(res, 404, { error: 'not_found' });
    }
    if (route === '/disconnect') {
      return operators.disconnect(agency.id, opId) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'not_found' });
    }
    return sendJson(res, 404, { error: 'not_found' });
  }

  return { handle, handles };
}

module.exports = { createAgencyPanelApi, CHECKS_PER_WINDOW };
