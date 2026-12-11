'use strict';

/*
 * Nazoratchi: operatorlardagi muammoni owner'ning Telegramiga yuboradi (owner panel → To'lovlar → "Telegramni ulash").
 *   - operator CAPTCHA so'radi (pauza);
 *   - operator ketma-ket FAIL_AFTER marta javob bermadi / login rad etildi / manba bloklandi.
 * Har muammo bir marta yuboriladi, tuzalganda — bir marta "tiklandi". Operatorlarga hech qanday so'rov yubormaydi:
 * faqat bor holatni o'qiydi (live.budgetStats, live.searchLog).
 */

const FAIL_AFTER = 3;
const BAD = {
  timeout: 'javob vaqtida kelmadi', upstream_unavailable: 'sayt javob bermayapti', site_down: 'sayt javob bermayapti',
  auth_failed: 'login rad etildi', auth_required: 'login kerak', rejected: 'so\'rovni rad etyapti', source_blocked: 'manba bloklandi (sayt ko\'chgan bo\'lishi mumkin)'
};
const esc = (v) => String(v == null ? '' : v).replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
const clock = (ms) => new Date(ms + 5 * 3600000).toISOString().slice(11, 16);

function createWatchdog({ live, accounts, send, log = console, intervalMs = 10 * 60000 }) {
  const open = new Map();          // 'captcha:id' | 'fail:id' -> ogohlantirilgan muammo
  let timer = null;

  // Hozirgi holat: yangi muammolar va tuzalganlari
  function scan() {
    const names = {};
    (live.allOperators ? live.allOperators() : []).forEach(o => { names[o.id] = o.name || o.id; });
    const name = (id) => names[id] || id;
    const problems = new Map(), healthy = new Set();

    const stats = live.budgetStats ? live.budgetStats().operators : [];
    stats.forEach(s => {
      if (s.pausedUntil) problems.set('captcha:' + s.id, '🧩 <b>' + esc(name(s.id)) + '</b>: CAPTCHA so\'radi, ' + clock(s.pausedUntil) + ' gacha so\'ralmaydi');
      else healthy.add('captcha:' + s.id);
    });

    // Jurnal yangisidan eskisiga: har operatorning operatorga borgan (bazadan emas) oxirgi javoblari
    const recent = new Map();
    (live.searchLog ? live.searchLog({ limit: 200 }) : []).forEach(entry => {
      if (entry.scope === 'test' || entry.scope === 'agency') return;
      entry.operators.forEach(o => {
        if (o.source === 'db' || o.status === 'pending') return;
        const bad = BAD[o.error] ? o.error : null;
        if (!bad && (o.error || o.status === 'busy')) return;          // navbat, limit, CAPTCHA — bu yerda hisoblanmaydi
        const list = recent.get(o.id) || [];
        if (list.length < FAIL_AFTER) list.push(bad);
        recent.set(o.id, list);
      });
    });
    recent.forEach((list, id) => {
      if (list[0] === null) healthy.add('fail:' + id);
      else if (list.length >= FAIL_AFTER && list.every(Boolean)) problems.set('fail:' + id, '⚠️ <b>' + esc(name(id)) + '</b>: ' + BAD[list[0]] + ' (ketma-ket ' + FAIL_AFTER + ' marta)');
    });
    return { problems, healthy, name };
  }

  async function check() {
    const chats = accounts.ownerChats();
    if (!chats.length) return null;
    const { problems, healthy, name } = scan();
    const lines = [];
    problems.forEach((text, key) => { if (!open.has(key)) { open.set(key, true); lines.push(text); } });
    [...open.keys()].forEach(key => {
      if (problems.has(key) || !healthy.has(key)) return;
      open.delete(key);
      const [kind, id] = key.split(':');
      lines.push('✅ <b>' + esc(name(id)) + '</b>: ' + (kind === 'captcha' ? 'CAPTCHA pauzasi tugadi' : 'yana javob beryapti'));
    });
    if (!lines.length) return null;
    const text = '<b>TezBooking nazoratchisi</b>\n\n' + lines.join('\n');
    for (const chat of chats) {
      try { await send(chat.id, text); } catch (e) { log.warn('[nazoratchi] xabar yuborilmadi:', e.description || e.message); }
    }
    return text;
  }

  return {
    check,
    start() { if (timer) return; timer = setInterval(() => { check().catch(e => log.warn('[nazoratchi]', e.message)); }, intervalMs); if (timer.unref) timer.unref(); },
    stop() { if (timer) clearInterval(timer); timer = null; }
  };
}

module.exports = { createWatchdog };
