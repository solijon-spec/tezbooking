/*
 * TezBooking — ovozli AI agent API'si (Gemini Live). Telefon ulash: server/voice/README.md
 *
 * Ovoz bu serverdan O'TMAYDI: brauzer (yoki telefon ko'prigi) Google'ga to'g'ridan-to'g'ri ulanadi. Server faqat bir martalik
 * qisqa kalit (ephemeral token) beradi, paket qidiradi va leadni yozadi. GEMINI_API_KEY hech qachon serverdan chiqmaydi.
 *
 * Ikki kirish, bitta mantiq:
 *   /api/admin/voice/*  owner panel sessiyasi bilan — /voice sinov sahifasi
 *   /api/voice/*        "Authorization: Bearer <VOICE_AGENT_TOKEN>" bilan — telefon ko'prigi va lead qabul qiluvchi dasturlar
 *
 *   GET  config    { ready, models, voices, agencies, callsLeft }
 *   POST session   { agencyId?, model?, voice?, leadId? | leadText?+leadSource? }  -> { callId, url, setup, maxMs }
 *   POST search    { callId, args }   search_packages funksiyasi  -> { result, prices, operators }
 *                  quick: true — 5 soniyada bori qaytadi, still_searching bo'lsa qayta so'raladi
 *   POST lead      { callId, args }   save_lead funksiyasi        -> { result }
 *   POST end       { callId }         suhbat tugadi: natija yozilmagan bo'lsa, so'rov menejerga yozib qo'yiladi  -> { saved }
 *                  { source, name?, phone?, contact?, text }      tashqaridan yangi lead -> { id, parsed, missing }
 *   GET  leads     ?status=new        oxirgi leadlar; &format=csv — telefon dasturiga yuklanadigan qo'ng'iroq ro'yxati
 *
 * AVA (Asterisk telefon dasturi, deploy/ava) — faqat /api/voice/*, so'rovlari oddiy forma (application/x-www-form-urlencoded):
 *   POST call      call_id, phone, campaign_id              -> { instructions, greeting }   suhbat boshida, 1 marta
 *   POST search    call_id, phone + search_packages maydonlari  -> { result }
 *   POST lead      call_id, phone + save_lead maydonlari        -> { result }
 *   POST end       call_id                                       -> { saved }
 *   U Gemini bilan o'zi gaplashadi, shuning uchun bu yerdan Google kaliti so'ramaydi.
 *
 * Agentlik egasining yordamchisi (sayt, mikrofon tugmasi; owner.js) — /api/agency/voice/*, firma sessiyasi va faol tarif bilan:
 *   GET  config    { ready, left }
 *   POST session   { name?, lang?, price? 'net'|'client' }  -> { callId, url, setup, maxMs, left }
 *   POST search    { callId, args }   -> { result, list, criteria, pending, operators }   5 soniyada bori; pending > 0 — davomi keyingi so'rovda
 *   POST end       { callId }
 *
 * Arizalar (firma paneli, "Arizalar" bo'limi) — xuddi shu yo'lda, firma faqat o'zinikini ko'radi:
 *   GET  leads     { leads, phone: { ready, live } }
 *   POST lead      { source, name, phone, contact, text }   qo'lda qo'shish    |   { id, phone?, name?, status? }   o'zgartirish
 *   POST dial      { id, consent: true }                    AI mijozga qo'ng'iroq qiladi (phone.js)
 *   POST instagram { token, reply }  |  { disconnect: true }  firmaning Instagram akkaunti (instagram.js)
 */
'use strict';

const crypto = require('crypto');
const { buildSetup, instructions, greeting, MODELS, VOICES, VOICE_NOTES, COUNTRIES } = require('./agent');
const { searchPackages } = require('./packages');
const owner = require('./owner');
const { createPhone } = require('./phone');
const { createInstagram } = require('./instagram');
const { parseNaturalLanguage } = require('../../js/agent-parser.js');

const GOOGLE = 'generativelanguage.googleapis.com';
const SOURCES = ['telegram', 'instagram', 'site', 'phone'];
const OPEN_LEAD_MS = 3 * 86400000;       // shu vaqt ichida o'sha chatdan kelgan xabar yangi ariza ochmaydi, boriga qo'shiladi
const STATUSES = ['manager_call', 'send_offer', 'call_later', 'not_interested', 'do_not_call'];
const MAX_CALL_MS = 10 * 60000;          // 3.8 Live ulanishi taxminan 10 daqiqa yashaydi; undan uzun suhbat kerak bo'lsa — sessionResumption
const MAX_SEARCHES = 25;                 // bitta qo'ng'iroqda (operator saytlariga ortiqcha so'rov ketmasin)
const SHORT_WAIT_MS = 5000;              // quick va AVA: bori shu vaqtda qaytadi, qolgani qayta so'ralganda (AVA javob kutayotganda agent jim turadi)
const text = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const phoneOf = (v) => { const d = String(v || '').replace(/[^\d+]/g, '').slice(0, 20); return d.replace(/\D/g, '').length >= 7 ? d : ''; };
const digits = (v) => String(v || '').replace(/\D/g, '');
const last9 = (v) => digits(v).slice(-9);
// "90 123 45 67" -> "+998901234567"
const dialable = (v) => { const d = digits(v); return d.length === 9 ? '+998' + d : d.length >= 11 && d.length <= 15 ? '+' + d : ''; };

// Matn ichidagi O'zbekiston raqami: "+998 90 123-45-67", "901234567". Sana va narxlar raqam deb olinmaydi
function findPhone(s) {
  const m = String(s || '').match(/(?<!\d)(?:\+?998[\s()-]*)?(\d{2})[\s()-]*(\d{3})[\s-]*(\d{2})[\s-]*(\d{2})(?!\d)/);
  return m ? '+998' + m.slice(1).join('') : '';
}
// Instagram'da post ostidan "narxi qancha?", "batafsil" deb yozishadi: davlati aytilmasa ham bu mijoz. Telegram'da esa oddiy suhbat bo'lishi mumkin
const PRICE_ASK = /narx|qancha|necha pul|batafsil|ma['ʻ’‘]?lumot|цен[аыу]|сколько|стоимост|подробн|прайс|\bprice|how much/i;
const ASK_PHONE = {
  uz: 'Assalomu alaykum! So\'rovingizni oldik. Telefon raqamingizni yozib qoldiring: mos paketlarni topib, sizga qo\'ng\'iroq qilamiz.',
  ru: 'Здравствуйте! Мы получили ваш запрос. Напишите, пожалуйста, номер телефона: подберём туры и позвоним вам.'
};
// Shaxsiy akkauntga ulangan bot hamma yozishmani ko'radi: tur so'rovi bo'lmagan xabar saqlanmasin
function isTourAsk(s) {
  if (/tur\s?paket|mehmonxona|hotel|\botel|sayohat|dam olmoq|dam olish|путевк|путёвк|отел[ьяие]|гостиниц|(^|[^а-яё])тур(ы|а|ов|пакет)?([^а-яё]|$)/i.test(s)) return true;
  const p = parseNaturalLanguage(String(s || '')).parameters;
  return !!p.country && (!!(p.date || p.nights || p.adults) || /\btur(i|lar\w*)?\b|paket|narx|qancha|chipta|bilet|сколько|цен|билет/i.test(s));
}

// AVA formasi: mijoz aytmagan maydon "{city}" ko'rinishida (to'ldirilmagan shablon) keladi — u yo'q deb olinadi
function formBody(raw) {
  const args = {};
  new URLSearchParams(raw).forEach((v, k) => { if (v.trim() && !/^(\{[\w.-]+\}|null|none|undefined)$/i.test(v.trim())) args[k] = v; });
  const { call_id: callId = '', caller_number: caller = '', campaign_id: campaign = '', ...rest } = args;
  if (rest.package_ids) rest.package_ids = rest.package_ids.split(/[\s,;]+/);
  return { callId, caller, campaign, args: rest };
}

function createVoiceApi({ db, live, accounts, agencyContext = () => null, rate = () => 0, adminAuthed, shield = null, clientIp = () => '',
  sendJson, readBody, box, igPollMs, env = process.env, fetchImpl = globalThis.fetch, WebSocketImpl, now = Date.now, log = console }) {
  const key = () => (env.GEMINI_API_KEY || '').trim();
  const workerToken = (env.VOICE_AGENT_TOKEN || '').trim();
  const workerOn = workerToken.length >= 32;
  if (workerToken && !workerOn) log.error('[voice] VOICE_AGENT_TOKEN 32 belgidan qisqa — /api/voice o\'chiq');
  const dailyMax = Math.max(1, Number(env.VOICE_DAILY_CALLS) || 60);
  const ownerMax = Math.max(1, Number(env.VOICE_OWNER_DAILY_CALLS) || 40);     // bitta firmaga kuniga
  const searchWaitMs = Math.max(3000, Math.min(40000, Number(env.VOICE_SEARCH_WAIT_MS) || 15000));
  const defaultModel = (env.GEMINI_LIVE_MODEL || '').trim() || MODELS[0];
  const models = [...new Set([defaultModel, ...MODELS])];

  const calls = new Map();               // callId -> qo'ng'iroq holati
  // shortcut: kunlik hisob xotirada — server qayta ishga tushsa noldan boshlanadi. Haqiqiy qo'ng'iroqlar ko'paysa bazaga ko'chiriladi
  let day = { key: '', n: 0, own: new Map() };       // own: firma id -> egasining suhbatlari soni
  const today = () => { const k = new Date(now() + 5 * 3600000).toISOString().slice(0, 10); if (day.key !== k) day = { key: k, n: 0, own: new Map() }; return day; };
  setInterval(() => { calls.forEach((c, id) => { if (now() - c.at > 3 * MAX_CALL_MS) calls.delete(id); }); }, 60000).unref();

  const q = {
    get: db.raw.prepare('SELECT * FROM voice_leads WHERE id = ?'),
    list: db.raw.prepare("SELECT * FROM voice_leads WHERE (? = '' OR status = ?) ORDER BY created_at DESC LIMIT 100"),
    blocked: db.raw.prepare("SELECT phone FROM voice_leads WHERE status = 'do_not_call' AND phone <> ''"),
    insert: db.raw.prepare(`INSERT INTO voice_leads (id, agency_id, source, name, phone, contact, text, chat_ref, created_at, updated_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    ofAgency: db.raw.prepare("SELECT * FROM voice_leads WHERE agency_id = ? AND source <> 'test' ORDER BY created_at DESC LIMIT 100"),
    openChat: db.raw.prepare("SELECT * FROM voice_leads WHERE agency_id = ? AND chat_ref = ? AND status = 'new' AND created_at > ? ORDER BY created_at DESC LIMIT 1"),
    edit: db.raw.prepare('UPDATE voice_leads SET name = ?, phone = ?, text = ?, status = ?, updated_at = ? WHERE id = ?'),
    called: db.raw.prepare('UPDATE voice_leads SET consent_at = ?, called_at = ?, call_state = ? WHERE id = ?'),
    callState: db.raw.prepare('UPDATE voice_leads SET call_state = ? WHERE id = ?'),
    withPhone: db.raw.prepare("SELECT * FROM voice_leads WHERE phone <> '' ORDER BY status = 'new' DESC, created_at DESC"),
    save: db.raw.prepare(`UPDATE voice_leads SET agency_id = ?, status = ?, name = COALESCE(NULLIF(?, ''), name), phone = COALESCE(NULLIF(?, ''), phone),
                          summary = ?, callback = ?, request = ?, offers = ?, updated_at = ? WHERE id = ?`)
  };
  const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch (e) { return null; } };
  const leadView = (r) => ({ id: r.id, agencyId: r.agency_id, source: r.source, status: r.status, name: r.name, phone: r.phone, contact: r.contact, text: r.text,
    summary: r.summary, callback: r.callback, request: parse(r.request), offers: parse(r.offers) || [], createdAt: r.created_at, updatedAt: r.updated_at,
    calledAt: r.called_at, callState: phone.state(r.id) || r.call_state });
  const newLead = (l) => { const id = crypto.randomUUID(); q.insert.run(id, l.agencyId || null, l.source, l.name || '', l.phone || '', l.contact || '', l.text || '', l.chatRef || '', now(), now()); return id; };
  // Oxirgi 9 raqam bo'yicha: "+998 90 123 45 67" va "901234567" — bitta odam
  const isBlocked = (phone) => { const p = last9(phone); return p.length === 9 && q.blocked.all().some(r => last9(r.phone) === p); };

  const activeAgencies = () => accounts.listAgencies().filter(a => a.status === 'active');
  function agencyFor(id) {
    const list = activeAgencies();
    const login = (env.VOICE_AGENCY || '').trim().toLowerCase();
    return (id ? list.find(a => a.id === id) : list.find(a => a.login.toLowerCase() === login) || list[0]) || null;
  }

  // Google'dan bir martalik kalit: faqat shu sozlama bilan, 1 marta, 2 daqiqa ichida ulanadi va suhbat bilan birga tugaydi
  async function ephemeralToken(setup) {
    const iso = (ms) => new Date(now() + ms).toISOString();
    let res;
    try {
      res = await fetchImpl('https://' + GOOGLE + '/v1beta/auth_tokens', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key() }, signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ uses: 1, expireTime: iso(MAX_CALL_MS + 2 * 60000), newSessionExpireTime: iso(2 * 60000), bidiGenerateContentSetup: setup })
      });
    } catch (e) { log.error('[voice] Google\'ga ulanib bo\'lmadi:', e.name); throw Object.assign(new Error('gemini'), { code: 'gemini_unreachable', status: 502 }); }
    const body = await res.json().catch(() => ({}));
    if (res.ok && typeof body.name === 'string' && body.name) return body.name;
    const g = String((body.error && body.error.status) || '').replace(/[^A-Z_]/g, '').slice(0, 40);
    const reason = JSON.stringify((body.error && body.error.details) || '');
    log.error('[voice] Gemini kalit bermadi:', res.status, g);         // faqat holat: javob matni va kalit jurnalga yozilmaydi
    const code = res.status === 429 ? 'gemini_quota' : /API_KEY/.test(reason) || res.status === 401 || res.status === 403 ? 'bad_key' : 'gemini_error';
    throw Object.assign(new Error('gemini'), { code, status: 502, detail: res.status + ' ' + g });
  }

  const liveUrl = (token) => `wss://${GOOGLE}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(token)}`;

  async function session(body, role) {
    if (!key()) return [503, { error: 'no_key' }];
    const row = body.leadId ? q.get.get(String(body.leadId)) : null;
    if (body.leadId && !row) return [404, { error: 'lead_not_found' }];
    if (row && isBlocked(row.phone)) return [409, { error: 'do_not_call' }];
    const model = body.model === undefined || body.model === '' ? defaultModel : body.model;
    const voice = body.voice === undefined || body.voice === '' ? VOICES[0] : body.voice;
    if (!models.includes(model) || !VOICES.includes(voice)) return [400, { error: 'bad_request' }];
    const agency = agencyFor(body.agencyId || (row && row.agency_id));
    if (!agency) return [400, { error: 'no_agency' }];
    if (today().n >= dailyMax) return [429, { error: 'daily_limit' }];

    const leadText = text(body.leadText, 1000);
    const lead = row ? { source: row.source, name: row.name, text: row.text }
      : leadText ? { source: SOURCES.includes(body.leadSource) ? body.leadSource : 'site', name: text(body.leadName, 80), text: leadText } : null;
    const setup = buildSetup({ model, voice, agency, rate: rate(), lead, now: now() });
    day.n++;
    let token;
    try { token = await ephemeralToken(setup); }
    catch (e) { day.n--; return [e.status || 502, { error: e.code || 'gemini_error', detail: e.detail }]; }
    const callId = crypto.randomBytes(16).toString('hex');
    const call = { at: now(), agencyId: agency.id, leadId: row ? row.id : null, source: role === 'admin' ? 'test' : 'phone', offers: new Map(), lastOffer: 0, searches: 0, criteria: null };
    calls.set(callId, call);
    if (lead) warmUp(call, lead.text);
    return [200, { callId, url: liveUrl(token), setup, model, voice, agency: { id: agency.id, name: agency.name }, maxMs: MAX_CALL_MS }];
  }

  // AVA suhbatni o'zi boshlaydi: biz unga ko'rsatma beramiz va uning call_id'si bo'yicha qidiruv/leadni shu suhbatga bog'laymiz
  function openPhoneCall({ callId, caller }, lead) {
    const agency = agencyFor(lead && lead.agency_id);
    if (!agency) return null;
    const call = { at: now(), agencyId: agency.id, leadId: lead ? lead.id : null, source: 'phone', phone: phoneOf(caller), ava: true, offers: new Map(), lastOffer: 0, searches: 0, criteria: null };
    calls.set('ava:' + callId, call);
    return { call, agency };
  }
  function phoneCall(body) {
    if (!body.callId) return [400, { error: 'bad_request' }];
    const outbound = !!body.campaign, p = last9(body.caller);
    if (outbound && isBlocked(body.caller)) {
      return [200, { greeting: "Assalomu alaykum! Kechirasiz, raqamingizga adashib qo'ng'iroq qilibmiz. Sog' bo'ling!",
        instructions: 'This person asked not to be called and was dialled by mistake. After your greeting call hangup_call at once. Offer nothing.' }];
    }
    if (today().n >= dailyMax) return [429, { error: 'daily_limit' }];
    // Kirish qo'ng'irog'ida oldingi xabar o'qilmaydi: raqam boshqa odamda bo'lishi mumkin
    const row = outbound && p.length === 9 ? q.withPhone.all().find(r => last9(r.phone) === p) : null;
    const opened = openPhoneCall(body, row);
    if (!opened) return [400, { error: 'no_agency' }];
    day.n++;
    const lead = row && row.text ? { source: row.source, name: row.name, text: row.text } : null;
    if (lead) warmUp(opened.call, lead.text);
    const about = { agency: opened.agency, rate: rate(), lead, now: now(), phone: true, outbound };
    return [200, { greeting: greeting(about), instructions: instructions(about) }];
  }

  const searchFor = (call, args, waitMs = searchWaitMs) => {
    const agency = accounts.agency(call.agencyId);
    return searchPackages({ live, agencyContext: agencyContext(call.agencyId), args, markup: accounts.markupOf(agency), rate: rate(), waitMs,
      nextId: () => 'p' + (++call.lastOffer) });
  };
  // Lead matnida hammasi aytilgan bo'lsa — qidiruv oldindan boshlanadi: mijoz go'shakni ko'targuncha natija keshda bo'ladi
  function warmUp(call, leadText) {
    const { parameters: p, missing } = parseNaturalLanguage(leadText);
    if (missing.some(m => m !== 'destination')) return;
    const quiet = Object.assign({}, call, { lastOffer: 0 });
    searchFor(quiet, { country: p.country, city: p.destination, date: p.date, nights: p.nights, adults: p.adults, children_ages: p.childrenAges }).catch(() => {});
  }

  async function search(body, call) {
    const short = call.ava || body.quick === true;
    // Qisqa kutishda bitta qidiruv bir necha marta so'raladi — u bitta hisoblanadi (operatorga ham qayta so'rov ketmaydi)
    const asked = JSON.stringify(body.args || {});
    if (!short || call.asked !== asked) call.searches++;
    call.asked = asked;
    if (call.searches > MAX_SEARCHES) return [200, { result: { status: 'limit', packages: [], note: 'Bu suhbatda qidiruvlar juda ko\'p. Leadni saqla, menejer davom ettiradi.' }, prices: [], operators: [] }];
    let r;
    try { r = await searchFor(call, body.args, short ? SHORT_WAIT_MS : searchWaitMs); }
    catch (e) {
      log.error('[voice] qidiruv xatosi:', e.message);
      return [200, { result: { status: 'unavailable', packages: [], note: "Qidiruv hozir ishlamadi. Paket yoki narx aytma: menejer qo'ng'iroq qilishini ayt va leadni saqla." }, prices: [], operators: [] }];
    }
    if (r.criteria) call.criteria = r.criteria;
    r.offers.forEach(o => call.offers.set(o.id, o));
    if (short && r.operators.some(o => o.status === 'pending')) {
      if (r.result.status === 'still_searching') r.result.note = "Operatorlar hali javob bermadi. Mijozga ozgina kutishini ayt, unga bitta savol ber va javobidan keyin xuddi shu ma'lumotlar bilan search_packages'ni qayta chaqir. Paket yoki narx aytma.";
      else r.result.note += " Qidiruv davom etyapti: birozdan keyin xuddi shu ma'lumotlar bilan qayta chaqirsang, to'liqroq ro'yxat keladi.";
    }
    // prices — suhbat matnida aytilgan narxni tekshirish uchun (js/voice-live.js unknownPrices)
    return [200, { result: r.result, prices: r.offers.map(o => o.client), operators: r.operators }];
  }

  function saveLead(body, call) {
    const a = body.args && typeof body.args === 'object' ? body.args : {};
    const summary = text(a.summary, 1500);
    if (!summary || !STATUSES.includes(a.next_step)) return [200, { result: { saved: false, note: 'summary va next_step kerak' } }];
    call.saved = true;
    if (!call.leadId) call.leadId = newLead({ agencyId: call.agencyId, source: call.source, phone: call.phone });
    const liked = (Array.isArray(a.package_ids) ? a.package_ids : []).map(id => call.offers.get(String(id))).filter(Boolean);
    const offers = (liked.length ? liked.map(o => Object.assign({ liked: true }, o)) : [...call.offers.values()].slice(-4));
    q.save.run(call.agencyId, a.next_step, text(a.name, 80), phoneOf(a.phone), summary, text(a.callback, 120),
      call.criteria ? JSON.stringify(call.criteria) : null, JSON.stringify(offers), now(), call.leadId);
    return [200, { result: { saved: true } }];
  }

  // Mijoz go'shakni birdan qo'ysa yoki aloqa uzilsa, model save_lead ga ulgurmaydi. Nima so'ragani ma'lum bo'lsa — yo'qolmaydi
  function endCall(call) {
    const c = call.criteria;
    if (call.saved || !c) return [200, { saved: false }];
    const wish = [COUNTRIES[c.country] || c.country, c.date + (c.dateTo ? ' – ' + c.dateTo : ''), c.nights + ' kecha', c.adults + ' katta' + (c.childAges.length ? ', bolalar: ' + c.childAges.join(', ') + ' yosh' : ''),
      c.budget ? 'byudjet $' + c.budget : ''].filter(Boolean).join(', ');
    saveLead({ args: { next_step: 'manager_call', summary: 'Suhbat xulosasiz uzilib qoldi. Mijoz so\'ragani: ' + wish + '. Menejer qayta bog\'lansin.' } }, call);
    return [200, { saved: true }];
  }

  function intake(body) {
    const l = { source: body.source, name: text(body.name, 80), phone: phoneOf(body.phone), contact: text(body.contact, 80), text: text(body.text, 1000), agencyId: null };
    if (!SOURCES.includes(l.source) || (!l.text && !l.phone && !l.contact)) return [400, { error: 'bad_request' }];
    if (body.agencyId) { const ag = agencyFor(String(body.agencyId)); if (!ag) return [400, { error: 'no_agency' }]; l.agencyId = ag.id; }
    const { parameters, missing } = parseNaturalLanguage(l.text);
    return [201, { id: newLead(l), parsed: parameters, missing }];
  }

  // ---------- Arizalar (firma paneli) va AI qo'ng'iroq ----------
  const phone = createPhone({ env, fetchImpl, WebSocketImpl, now, log, onIncoming: (caller) => onIncoming(caller) });
  // Mijoz agentlikning Telegramiga (server/telegram/bot.js) yoki Instagramiga (instagram.js) yozdi. null — tur so'rovi emas, hech narsa saqlanmaydi.
  // ask — yangi ariza, raqami yo'q: mijozga shu matn yuboriladi
  function fromChat({ agencyId, source, chatRef, name, contact, phone: shared, text: body }) {
    const msg = text(body, 1000), number = phoneOf(shared) || findPhone(msg);
    const open = q.openChat.get(agencyId, chatRef, now() - OPEN_LEAD_MS);
    if (open) {
      q.edit.run(open.name, number || open.phone, (open.text + '\n' + msg).trim().slice(-1000), open.status, now(), open.id);
      return { id: open.id, ask: '' };
    }
    if (!isTourAsk(msg) && !(source === 'instagram' && PRICE_ASK.test(msg))) return null;
    return { id: newLead({ agencyId, source, chatRef, name: text(name, 80), contact: text(contact, 80), phone: number, text: msg }),
      ask: number ? '' : ASK_PHONE[/[а-яё]{3}/i.test(msg) && !/[ўқғҳ]/i.test(msg) ? 'ru' : 'uz'] };
  }
  function editLead(body, agency) {
    if (body.id === undefined) return intake(Object.assign({}, body, { agencyId: agency.id }));
    const row = q.get.get(String(body.id));
    if (!row || row.agency_id !== agency.id) return [404, { error: 'lead_not_found' }];
    const number = body.phone === undefined ? row.phone : dialable(body.phone);
    if (body.phone && !number) return [400, { error: 'bad_phone' }];
    if (body.status !== undefined && body.status !== 'new' && !STATUSES.includes(body.status)) return [400, { error: 'bad_request' }];
    q.edit.run(body.name === undefined ? row.name : text(body.name, 80), number, row.text, body.status || row.status, now(), row.id);
    return [200, { ok: true }];
  }
  async function phoneTool(name, args, call) {
    const r = name === 'search_packages' ? await search({ args }, call) : name === 'save_lead' ? saveLead({ args }, call) : null;
    return r ? r[1].result : { error: 'unknown_function' };
  }
  async function dial(body, agency) {
    const row = q.get.get(String(body.id || ''));
    if (!row || row.agency_id !== agency.id) return [404, { error: 'lead_not_found' }];
    if (body.consent !== true) return [400, { error: 'consent_required' }];
    const number = dialable(row.phone), no = phone.refuse(number);
    if (no) return [409, { error: no }];
    const [status, s] = await session({ leadId: row.id }, 'worker');
    if (status !== 200) return [status, s];
    const call = calls.get(s.callId), done = (state) => { calls.delete(s.callId); endCall(call); q.callState.run(state, row.id); };
    q.called.run(now(), now(), '', row.id);
    try {
      await phone.dial({ id: row.id, number, session: s, onEnd: done, onTool: (name, args) => phoneTool(name, args, call) });
    } catch (e) { log.error('[voice] telefon:', e.message); done('failed'); return [502, { error: 'phone_error' }]; }
    return [200, { ok: true }];
  }

  // Mijoz o'zi qo'ng'iroq qildi. Raqami arizalarda bo'lsa — o'sha firma nomidan gaplashiladi; oldingi xabari o'qilmaydi (raqam boshqa odamda bo'lishi mumkin)
  async function onIncoming(caller) {
    const p = last9(caller), row = p.length === 9 ? q.withPhone.all().find(r => last9(r.phone) === p) : null;
    const [status, s] = await session({ agencyId: (row && (agencyFor(row.agency_id) || {}).id) || undefined }, 'worker');
    if (status !== 200) { log.error('[voice] kiruvchi qo\'ng\'iroq:', s.error); return null; }
    const call = calls.get(s.callId);
    call.phone = dialable(caller) || phoneOf(caller);       // tarmoqdan "+"siz keladi, ro'yxatdan qayta qo'ng'iroq qilsa bo'lsin
    return { session: s, onTool: (name, args) => phoneTool(name, args, call), onEnd: () => { calls.delete(s.callId); endCall(call); } };
  }
  const instagram = createInstagram({ db, accounts, box, onChat: fromChat, fetchImpl, now, log, pollMs: igPollMs });

  // AVA "Call Scheduling" CSV'si: hali terilmagan va "qo'ng'iroq qilmang" demagan mijozlar, har raqam bir marta
  function callList() {
    const seen = new Set();
    const cell = (v) => '"' + String(v).replace(/^[=+@\t\r-]+/, '').replace(/"/g, '""') + '"';      // ism Excel'da formula bo'lib ochilmasin
    const rows = q.withPhone.all().filter(r => r.status === 'new' && dialable(r.phone) && !seen.has(last9(r.phone)) && seen.add(last9(r.phone)) && !isBlocked(r.phone));
    return ['name,phone_number,agent,timezone,caller_id,custom_vars', ...rows.map(r => [cell(r.name), dialable(r.phone), 'tezbooking', 'Asia/Tashkent', '', ''].join(','))].join('\r\n') + '\r\n';
  }

  function config() {
    return { ready: !!key(), models, voices: VOICES, voiceNotes: VOICE_NOTES, callsLeft: Math.max(0, dailyMax - today().n), dailyMax, worker: workerOn,
      agencies: activeAgencies().map(a => ({ id: a.id, name: a.name, markup: a.markup })), defaultAgency: (agencyFor() || {}).id || null };
  }

  // ---------- Agentlik egasining yordamchisi (owner.js) ----------
  const ownerLeft = (id) => Math.max(0, ownerMax - (today().own.get(id) || 0));
  async function ownerSession(body, agency) {
    if (!key()) return [503, { error: 'no_key' }];
    if (!ownerLeft(agency.id)) return [429, { error: 'daily_limit' }];
    const setup = owner.buildSetup({ model: defaultModel, voice: VOICES[0], agency, rate: rate(), now: now(),
      name: owner.cleanName(body.name), lang: owner.LANGS[body.lang] ? body.lang : 'uz', price: body.price === 'client' ? 'client' : 'net' });
    const used = today().own, count = (n) => used.set(agency.id, (used.get(agency.id) || 0) + n);
    count(1);                                        // avval hisoblanadi: bir vaqtda ochilgan oynalar limitdan oshmasin
    let token;
    try { token = await ephemeralToken(setup); }
    catch (e) { count(-1); return [e.status || 502, { error: e.code || 'gemini_error' }]; }
    const callId = crypto.randomBytes(16).toString('hex');
    calls.set('own:' + callId, { at: now(), agencyId: agency.id, lastOffer: 0, searches: 0 });
    return [200, { callId, url: liveUrl(token), setup, maxMs: MAX_CALL_MS, left: ownerLeft(agency.id) }];
  }
  async function ownerSearch(body, call) {
    const asked = JSON.stringify(body.args || {});
    if (call.asked !== asked) call.searches++;        // bitta qidiruv bo'lak-bo'lak so'raladi
    call.asked = asked;
    const empty = (status, note) => [200, { result: { status, packages: [], note }, list: [], criteria: null, pending: 0, operators: [] }];
    if (call.searches > MAX_SEARCHES) return empty('limit', 'Too many searches in this conversation. Ask the person to close it and start again.');
    try {
      const { offers, ...r } = await owner.ownerSearch({ live, agencyContext: agencyContext(call.agencyId), args: body.args, markup: accounts.markupOf(accounts.agency(call.agencyId)),
        rate: rate(), waitMs: SHORT_WAIT_MS, nextId: () => 'p' + (++call.lastOffer), names: new Map((live.allOperators ? live.allOperators() : []).map(o => [o.id, o.name])) });
      return [200, r];
    } catch (e) {
      log.error('[voice] qidiruv xatosi:', e.message);
      return empty('unavailable', 'The search did not work just now. Name no hotel or price; suggest trying again in a minute.');
    }
  }
  async function ownerRoute(req, res, route) {
    const agency = accounts.agencyOf(req);
    if (!agency) return sendJson(res, 401, { error: 'login_required' });
    if (!accounts.isActive(agency)) return sendJson(res, 402, { error: 'subscription_required' });
    if (route === 'config') return sendJson(res, 200, { ready: !!key(), left: ownerLeft(agency.id) });
    if (route === 'leads') return sendJson(res, 200, { leads: q.ofAgency.all(agency.id).map(leadView), phone: { ready: phone.ready && !!key(), live: phone.live }, instagram: instagram.view(agency.id) });
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) return sendJson(res, 400, { error: 'bad_request' });
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) { return sendJson(res, e.status || 400, { error: 'bad_request' }); }
    if (!body || typeof body !== 'object') return sendJson(res, 400, { error: 'bad_request' });
    if (route === 'session') return sendJson(res, ...await ownerSession(body, agency));
    if (route === 'lead') return sendJson(res, ...editLead(body, agency));
    if (route === 'dial') return sendJson(res, ...await dial(body, agency));
    if (route === 'instagram') return sendJson(res, ...await instagram.connect(agency.id, body));
    const id = 'own:' + String(body.callId || ''), call = calls.get(id);
    if (!call || call.agencyId !== agency.id) return sendJson(res, 404, { error: 'call_not_found' });
    if (route === 'end') { calls.delete(id); return sendJson(res, 200, { ok: true }); }
    return sendJson(res, ...await ownerSearch(body, call));
  }

  function workerAuthed(req) {
    const m = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i);
    if (!workerOn || !m) return false;
    const h = (s) => crypto.createHash('sha256').update(s).digest();
    return crypto.timingSafeEqual(h(m[1]), h(workerToken));
  }

  const ROUTES = { config: 'GET', leads: 'GET', session: 'POST', call: 'POST', search: 'POST', lead: 'POST', end: 'POST' };
  const OWNER_ROUTES = { config: 'GET', session: 'POST', search: 'POST', end: 'POST', leads: 'GET', lead: 'POST', dial: 'POST', instagram: 'POST' };
  const handles = (pathname) => /^\/api\/(admin\/|agency\/)?voice(\/|$)/.test(pathname);
  async function handle(req, res, pathname, url) {
    const [, own] = pathname.match(/^\/api\/agency\/voice\/([a-z]+)$/) || [];
    if (own) {
      if (!OWNER_ROUTES[own]) return sendJson(res, 404, { error: 'not_found' });
      if (req.method !== OWNER_ROUTES[own]) return sendJson(res, 405, { error: 'method' });
      return ownerRoute(req, res, own);
    }
    const [, admin, route] = pathname.match(/^\/api\/(admin\/)?voice\/([a-z]+)$/) || [];
    if (!ROUTES[route]) return sendJson(res, 404, { error: 'not_found' });
    if (admin ? !adminAuthed(req) : !workerAuthed(req)) {
      if (!admin && shield) shield.report(clientIp(req), 'auth_fail', 'voice');
      return sendJson(res, 401, { error: 'unauthorized' });
    }
    if (req.method !== ROUTES[route]) return sendJson(res, 405, { error: 'method' });
    if (route === 'config') return sendJson(res, 200, config());
    if (route === 'leads' && url.searchParams.get('format') === 'csv') {
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="qongiroqlar.csv"', 'Cache-Control': 'no-store' });
      return res.end(callList());
    }
    if (route === 'leads') { const s = url.searchParams.get('status') || ''; return sendJson(res, 200, { leads: q.list.all(s, s).map(leadView) }); }

    if (!admin && /^application\/x-www-form-urlencoded/i.test(req.headers['content-type'] || '')) {
      let form;
      try { form = formBody(await readBody(req)); } catch (e) { return sendJson(res, e.status || 400, { error: 'bad_request' }); }
      return avaRoute(res, route, form);
    }
    if (route === 'call') return sendJson(res, 400, { error: 'bad_request' });
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) return sendJson(res, 400, { error: 'bad_request' });
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) { return sendJson(res, e.status || 400, { error: 'bad_request' }); }
    if (!body || typeof body !== 'object') return sendJson(res, 400, { error: 'bad_request' });
    if (route === 'session') return sendJson(res, ...await session(body, admin ? 'admin' : 'worker'));
    if (route === 'lead' && body.callId === undefined) return sendJson(res, ...intake(body));
    const call = calls.get(String(body.callId || ''));
    if (!call) return sendJson(res, 404, { error: 'call_not_found' });
    if (route === 'end') return sendJson(res, ...endCall(call));
    return sendJson(res, ...(route === 'search' ? await search(body, call) : saveLead(body, call)));
  }

  // AVA so'rovi. Javobda faqat result: u to'g'ridan-to'g'ri modelga boradi, operator nomlari unda bo'lmasligi kerak
  async function avaRoute(res, route, form) {
    if (route === 'call') return sendJson(res, ...phoneCall(form));
    if (route === 'end') { const call = calls.get('ava:' + form.callId); return sendJson(res, ...(call ? endCall(call) : [200, { saved: false }])); }
    if ((route !== 'search' && route !== 'lead') || !form.callId) return sendJson(res, 400, { error: 'bad_request' });
    // Server suhbat o'rtasida qayta ishga tushgan bo'lsa ham mijoz javobsiz qolmaydi: suhbat shu yerdan davom etadi
    const call = calls.get('ava:' + form.callId) || (openPhoneCall(form, null) || {}).call;
    if (!call) return sendJson(res, 400, { error: 'no_agency' });
    const [status, body] = route === 'search' ? await search(form, call) : saveLead(form, call);
    return sendJson(res, status, { result: body.result });
  }

  return { handles, handle, fromChat, phone, instagram };
}

module.exports = { createVoiceApi, isTourAsk, findPhone };
