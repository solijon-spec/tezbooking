/*
 * TezBooking — agentlik kengaytmasi (brauzer) bilan server o'rtasidagi API.
 *
 * G'oya: operatorga so'rov serverdan emas, firmaning O'Z kompyuteridagi brauzer kengaytmasidan, uning O'Z login qilingan
 * sessiyasida (o'z cookie, o'z IP) ketadi. Login va CAPTCHA'ni DOIM odam brauzerda yechadi — dastur hech qachon CAPTCHA'ni
 * yechmaydi, aylanib o'tmaydi, soxta IP/user ishlatmaydi, akkaunt yaratmaydi.
 *
 * Ikki tomon:
 *   Kengaytma (token bilan):
 *     POST /api/agent/pair    { code }               -> { token, agencyId }      (bir martalik 6 xonali kod)
 *     POST /api/agent/config  { token }              -> { origins:[...] }         ruxsat etilgan operator domenlari
 *     POST /api/agent/jobs    { token }              -> { jobs:[{id,url,method,headers,body}] }  (long-poll)
 *     POST /api/agent/result  { token, id, result }  -> { ok:true }              result: {status,headers,body} yoki {error}
 *
 *   Xavfsizlik: kengaytma faqat shu firma ulagan operator domenlariga so'rov yuboradi (origins allowlist). Server
 *   boshqa saytga yo'naltira olmaydi — kengaytma ro'yxatdan tashqari URL'ni rad etadi (firma cookie'si o'g'irlanmasin).
 *   Firma paneli (cookie bilan — accounts.agencyOf):
 *     POST /api/agency/agent/code     -> { code, ttl }          "Bu kompyuterni ulash"
 *     GET  /api/agency/agent/status   -> { connected, lastSeen, queued }
 */
'use strict';

const AGENT_PATHS = new Set(['/api/agent/pair', '/api/agent/config', '/api/agent/jobs', '/api/agent/result']);
const AGENCY_PATHS = new Set(['/api/agency/agent/code', '/api/agency/agent/status']);
const TOKEN_RE = /^[a-f0-9]{64}$/;

// allowedOrigins(agencyId) -> firma ulagan operatorlarning domenlari (kengaytma allowlist'i). Yo'q bo'lsa — bo'sh.
function createAgentApi({ bridge, accounts, sendJson, readBody, allowedOrigins = () => [] }) {
  function handles(pathname) { return AGENT_PATHS.has(pathname) || AGENCY_PATHS.has(pathname); }

  // Operator HTML sahifasi katta bo'ladi (70 KB+), shuning uchun /api/agent/result uchun chegara kattaroq.
  // Boshqa endpointlar (pair/config/jobs) kichik — 64 KB yetarli.
  const RESULT_MAX = Math.max(256 * 1024, Number(process.env.LIVE_AGENT_RESULT_MAX) || 8 * 1024 * 1024);
  async function parseBody(req, max) {
    try { return JSON.parse((await readBody(req, max || 64 * 1024)) || '{}'); } catch (e) { return null; }
  }

  async function handle(req, res, pathname) {
    // --- Firma paneli (cookie) ---
    if (AGENCY_PATHS.has(pathname)) {
      const agency = accounts.agencyOf(req);
      if (!agency) return sendJson(res, 401, { error: 'login_required' });
      if (pathname === '/api/agency/agent/status') {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method' });
        return sendJson(res, 200, bridge.status(agency.id));
      }
      // /api/agency/agent/code
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method' });
      return sendJson(res, 200, bridge.issueCode(agency.id));
    }

    // --- Kengaytma (token) ---
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method' });
    // Natija endpointida operator HTML'i katta bo'lishi mumkin — chegarani oshiramiz (64 KB → RESULT_MAX)
    const b = await parseBody(req, pathname === '/api/agent/result' ? RESULT_MAX : 64 * 1024);
    if (b === null) return sendJson(res, 400, { error: 'bad_request' });

    if (pathname === '/api/agent/pair') {
      const r = bridge.pair(String(b.code || '').replace(/\D/g, '').slice(0, 6));
      if (!r) return sendJson(res, 400, { error: 'bad_code' });
      return sendJson(res, 200, r);
    }

    const token = String(b.token || '');
    const tokenAgency = TOKEN_RE.test(token) ? bridge.agencyOfToken(token) : null;
    if (!tokenAgency) return sendJson(res, 401, { error: 'bad_token' });

    if (pathname === '/api/agent/config') {
      let origins = [];
      try { origins = (allowedOrigins(tokenAgency) || []).filter(Boolean); } catch (e) { origins = []; }
      return sendJson(res, 200, { origins });
    }
    if (pathname === '/api/agent/jobs') {
      const jobs = await bridge.claim(token).catch(() => []);
      return sendJson(res, 200, { jobs });
    }
    if (pathname === '/api/agent/result') {
      const ok = bridge.deliver(token, String(b.id || ''), b.result && typeof b.result === 'object' ? b.result : {});
      return sendJson(res, ok ? 200 : 400, ok ? { ok: true } : { error: 'bad_job' });
    }
    return sendJson(res, 404, { error: 'not_found' });
  }

  return { handles, handle };
}

module.exports = { createAgentApi };
