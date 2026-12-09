/*
 * TezBooking — bronlar API'si va jonli yangilanishlar.
 *
 *   GET  /api/bookings           firmaning o'z faol bron so'rovlari (mehmonga — bo'sh ro'yxat)
 *   POST /api/bookings           yangi bron so'rovi  { key, product, title, op, price?, at?, verify? }
 *                                -> 201 yangi | 409 already_booked (shu firmada bor) | 409 not_available | 409 recheck
 *   POST /api/bookings/cancel    o'z bron so'rovini bekor qilish  { key }
 *   GET  /api/bookings/history?key=...   o'z faol yozuvining tarixi
 *   GET  /api/events             jonli yangilanishlar (Server-Sent Events) — faqat kirgan firma (o'z o'zgarishlari) va admin (hammasi)
 *
 * 2026-12-06 audit bo'yicha:
 *   - bron har firmaniki alohida: boshqa firma yozuvi, kaliti va tarixi hech qachon qaytarilmaydi; TezBooking'dagi yozuv
 *     operatordagi joyni band qilmaydi, shuning uchun boshqa firmalarda tur yashirilmaydi;
 *   - yozuv — "bron so'rovi" (requested); operator tasdiqlaganini owner panelda belgilaydi (confirmed);
 *   - narx brauzerdan olinmaydi: server o'zi operatordan olgan natijadan topadi (verify), joyi yo'q bo'lsa — rad etiladi.
 */
'use strict';

const { PRODUCTS } = require('./db');

const MAX_KEY = 300, MAX_TEXT = 200;

const SSE_PER_AGENCY = 12;      // bitta firma (yoki admin) ochiq jonli ulanishlari: bitta firma hamma 200 joyni band qila olmasin

function createBookingsApi({ db, sendJson, readBody, accounts, clientIp = (req) => req.socket.remoteAddress || '', isAdmin = () => false, verify = null }) {
  // ---------- Jonli ulanishlar (SSE) ----------
  // Har ulanish kimniki: admin (hamma o'zgarish) yoki firma (faqat o'zinikiga tegishli). Loginsiz ulanib bo'lmaydi —
  // aks holda begona odam tizimdagi har o'zgarishni ko'rib, umumiy 200 ta joyni band qilib qo'yardi.
  const clients = new Map();               // res -> { agencyId | null (admin) }
  const perAgency = new Map();
  let version = 0;

  // agencyId — o'zgarish qaysi firmaga tegishli (yo'q bo'lsa — faqat adminga: masalan yangi firma ro'yxatdan o'tdi)
  function notify(reason, agencyId) {
    version++;
    const msg = `event: bookings\ndata: ${JSON.stringify({ v: version, reason })}\n\n`;
    clients.forEach((who, res) => {
      if (who.agencyId && who.agencyId !== agencyId) return;
      try { res.write(msg); } catch (e) { clients.delete(res); }
    });
  }
  // Har 25 soniyada bo'sh xabar — proksi va brauzer ulanishni uzib qo'ymasligi uchun
  const ping = setInterval(() => clients.forEach((who, res) => { try { res.write(': ping\n\n'); } catch (e) { clients.delete(res); } }), 25000);
  ping.unref();

  function handleEvents(req, res) {
    const admin = !!isAdmin(req);
    const agency = admin ? null : accounts.agencyOf(req);
    if (!admin && !agency) return sendJson(res, 401, { error: 'login_required' });
    if (clients.size >= 200) return sendJson(res, 503, { error: 'busy' });
    const owner = admin ? 'admin' : agency.id;
    if ((perAgency.get(owner) || 0) >= SSE_PER_AGENCY) return sendJson(res, 429, { error: 'too_many_streams' });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no'
    });
    res.write(`retry: 3000\nevent: hello\ndata: ${JSON.stringify({ v: version })}\n\n`);
    clients.set(res, { agencyId: admin ? null : agency.id });
    perAgency.set(owner, (perAgency.get(owner) || 0) + 1);
    req.on('close', () => {
      clients.delete(res);
      const n = (perAgency.get(owner) || 1) - 1;
      if (n > 0) perAgency.set(owner, n); else perAgency.delete(owner);
    });
  }

  // ---------- Tekshirish ----------
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  function cleanBooking(b) {
    if (!b || typeof b !== 'object') return null;
    const key = typeof b.key === 'string' ? b.key : '';
    if (!key || key.length > MAX_KEY || /[\u0000-\u001f]/.test(key)) return null;
    const product = PRODUCTS.includes(b.product) ? b.product : (key.startsWith('F|') ? 'flight' : 'tour');
    const title = str(b.title, MAX_TEXT);
    if (!title) return null;
    const price = typeof b.price === 'number' && isFinite(b.price) && b.price >= 0 && b.price < 1e7 ? Math.round(b.price * 100) / 100 : null;
    const at = typeof b.at === 'number' && isFinite(b.at) ? b.at : null;
    return { key, product, title, op: str(b.op, MAX_TEXT), price, at, source: b.source === 'import' ? 'import' : 'site' };
  }
  async function jsonBody(req) {
    // Faqat JSON (cookie bilan ishlaydigan so'rovlarni boshqa saytdan oddiy forma orqali yuborib bo'lmasin)
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) return null;
    try { return JSON.parse(await readBody(req)); } catch (e) { return null; }
  }

  // Firmaga ko'rsatiladigan o'z yozuvi (ichki id va boshqa maydonlarsiz)
  const own = (b) => ({ key: b.key, product: b.product, title: b.title, op: b.op, price: b.price, priceChecked: !!b.priceChecked,
    status: b.status, from: b.from, to: b.to, at: b.at, mine: true });

  // ---------- Marshrutlar ----------
  async function handle(req, res, pathname, url) {
    if (pathname === '/api/events') {
      if (req.method !== 'GET') return sendJson(res, 405, { error: 'method' });
      return handleEvents(req, res);
    }
    // Kim so'rayapti: tur firma (login qilgan) yoki mehmon
    const agency = accounts.agencyOf(req);

    if (pathname === '/api/bookings') {
      if (req.method === 'GET') {
        // Faqat firmaning o'z yozuvlari (boshqa firmalarniki — na nomi, na kaliti)
        const list = agency ? db.listActive(agency.id).map(own) : [];
        return sendJson(res, 200, { bookings: list, v: version });
      }
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method' });
      // Bron so'rovi: faqat login qilgan va tarifi faol tur firma
      if (!agency) return sendJson(res, 401, { error: 'login_required' });
      if (!accounts.isActive(agency)) return sendJson(res, 402, { error: 'subscription_required' });
      const body = await jsonBody(req);
      const input = cleanBooking(body);
      if (!input) return sendJson(res, 400, { error: 'bad_request' });
      input.agencyId = agency.id;
      input.agencyName = agency.name;
      // Narx va joy — serverning o'z qidiruv natijasidan (tur va mehmonxona; aviachiptada tekshiruv yo'q — narx belgisiz qoladi)
      if (verify && body && body.verify && input.product !== 'flight') {
        const check = await verify(agency, body.verify);
        if (check && (check.status === 'sold_out' || check.status === 'no_price')) return sendJson(res, 409, { error: 'not_available' });
        if (check && check.status === 'not_found') return sendJson(res, 409, { error: 'recheck' });
        if (check && check.status === 'ok') {
          input.clientPrice = input.price;
          input.price = Math.round(check.price * 100) / 100;
          input.priceChecked = true;
        }
      }
      const r = db.createBooking(input);
      if (!r.created) return sendJson(res, 409, { error: 'already_booked', booking: own(r.booking) });
      notify('created', agency.id);
      return sendJson(res, 201, { booking: own(r.booking) });
    }
    if (pathname === '/api/bookings/cancel') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method' });
      if (!agency) return sendJson(res, 401, { error: 'login_required' });
      const body = await jsonBody(req);
      const key = body && typeof body.key === 'string' ? body.key : '';
      if (!key || key.length > MAX_KEY) return sendJson(res, 400, { error: 'bad_request' });
      const b = db.cancelBooking(key, 'site', agency.id);
      if (!b) return sendJson(res, 404, { error: 'not_found' });
      notify('cancelled', agency.id);
      return sendJson(res, 200, { booking: own(b) });
    }
    if (pathname === '/api/bookings/history') {
      if (!agency) return sendJson(res, 401, { error: 'login_required' });
      const key = url.searchParams.get('key') || '';
      const b = key && key.length <= MAX_KEY ? db.activeOf(agency.id, key) : null;
      if (!b) return sendJson(res, 404, { error: 'not_found' });
      const h = db.history(b.id);
      return h ? sendJson(res, 200, { events: h }) : sendJson(res, 404, { error: 'not_found' });
    }
    return sendJson(res, 404, { error: 'not_found' });
  }

  return { handle, notify, clientCount: () => clients.size };
}

module.exports = { createBookingsApi };
