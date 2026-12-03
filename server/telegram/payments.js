'use strict';

/*
 * Telegramda to'lovni tasdiqlash (owner uchun).
 *   - Owner panel → To'lovlar → "Telegramni ulash" 8 xonali kod beradi, owner botga /owner KOD yuboradi (bir marta, 10 daqiqa).
 *   - Firma chek yuborsa — owner'ga chek rasmi va "Tasdiqlash / Rad etish" tugmalari keladi.
 *   - Tasdiqlash ikki bosqichli: "Pul tushdimi?" → "Ha, pul tushdi". Faqat ulangan owner suhbati qaror qila oladi.
 *   - Qaror panelda ham, botda ham bo'lsa — firmaning ulangan Telegramiga natija yuboriladi.
 */

const REASONS = { n: 'not_received', w: 'wrong_amount', u: 'bad_receipt' };
const REASON_TXT = {
  uz: { not_received: 'pul hisobga tushmagan', wrong_amount: 'summa to\'g\'ri kelmadi', bad_receipt: 'chek o\'qilmadi' },
  ru: { not_received: 'деньги не поступили', wrong_amount: 'сумма не совпала', bad_receipt: 'чек не читается' }
};
const esc = (v) => String(v == null ? '' : v).replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
const grp = (v) => String(Math.round(v || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const day = (ms) => { const d = new Date(ms + 5 * 3600000); const p = n => String(n).padStart(2, '0'); return p(d.getUTCDate()) + '.' + p(d.getUTCMonth() + 1) + '.' + d.getUTCFullYear(); };
const plan = (m) => (m === 12 ? '1 yillik' : m + ' oylik');
const amount = (p) => (p.currency === 'UZS' ? grp(p.amount) + ' so\'m' : '$' + grp(p.amount) + (p.amountUzs ? ' (≈ ' + grp(p.amountUzs) + ' so\'m)' : ''));

function createPaymentDesk({ api, accounts, raw, log = console }) {
  const chatsOf = raw.prepare('SELECT chat_id, lang FROM tg_chats WHERE agency_id = ?');
  const btn = (text, data) => ({ text, callback_data: data });
  const mainKb = (id) => ({ inline_keyboard: [[btn('✅ Tasdiqlash', 'pay:a:' + id), btn('❌ Rad etish', 'pay:r:' + id)]] });
  const askKb = (id) => ({ inline_keyboard: [[btn('✅ Ha, pul tushdi', 'pay:y:' + id)], [btn('⬅️ Orqaga', 'pay:b:' + id)]] });
  const whyKb = (id) => ({ inline_keyboard: [[btn('Pul tushmagan', 'pay:n:' + id)], [btn('Summa to\'g\'ri kelmadi', 'pay:w:' + id)], [btn('Chek o\'qilmadi', 'pay:u:' + id)], [btn('⬅️ Orqaga', 'pay:b:' + id)]] });
  const isOwner = (chatId) => accounts.ownerChats().some(x => x.id === String(chatId));
  const send = (chatId, text) => api.call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML' });

  // /owner KOD
  async function link(msg, code) {
    const chatId = String(msg.chat.id);
    const name = msg.from ? [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ') : '';
    if (!/^\d{8}$/.test(String(code || '')) || !accounts.useOwnerCode(code, chatId, name)) {
      return send(chatId, '❌ Kod noto\'g\'ri yoki muddati o\'tgan. Owner panel → To\'lovlar bo\'limidan yangi kod oling.');
    }
    return send(chatId, '✅ Ulandi. Firmalar to\'lov chekini yuborganda shu yerga keladi.');
  }

  async function onPayment(type, p) {
    if (type === 'receipt') {
      const caption = '💳 <b>Yangi to\'lov cheki</b>\n\nFirma: <b>' + esc(p.agency) + '</b> (' + esc(p.login) + ')\nTarif: ' + plan(p.months) +
        '\nSumma: <b>' + amount(p) + '</b>\nTo\'lov raqami: <code>' + esc(p.id.slice(0, 8).toUpperCase()) + '</code>\n\nPul hisobingizga tushganini tekshiring, keyin tasdiqlang.';
      const receipt = accounts.receiptOf(p.id);
      for (const o of accounts.ownerChats()) {
        try {
          if (receipt) await api.upload('sendPhoto', { chat_id: o.id, caption, parse_mode: 'HTML', reply_markup: mainKb(p.id) }, 'photo', receipt.file);
          else await api.call('sendMessage', { chat_id: o.id, text: caption, parse_mode: 'HTML', reply_markup: mainKb(p.id) });
        } catch (e) {
          log.error('[telegram] chek rasmi yuborilmadi:', e.description || e.message);
          try { await api.call('sendMessage', { chat_id: o.id, text: caption + '\n\nChek rasmini owner panelda ko\'ring.', parse_mode: 'HTML', reply_markup: mainKb(p.id) }); } catch (x) { /* panelda baribir ko'rinadi */ }
        }
      }
      return;
    }
    for (const c of chatsOf.all(p.agencyId)) {
      const ru = c.lang === 'ru';
      const text = type === 'paid'
        ? (ru ? '✅ Оплата подтверждена. Тариф активен до <b>' + day(p.to) + '</b>.' : '✅ To\'lovingiz tasdiqlandi. Tarif <b>' + day(p.to) + '</b> gacha ochiq.')
        : (ru ? '❌ Оплата не подтверждена' : '❌ To\'lov tasdiqlanmadi') + (REASON_TXT[ru ? 'ru' : 'uz'][p.reason] ? ': ' + REASON_TXT[ru ? 'ru' : 'uz'][p.reason] : '') + '.';
      try { await send(c.chat_id, text); } catch (e) { /* bot bloklangan bo'lishi mumkin */ }
    }
  }

  async function callback(cb) {
    const chatId = String(cb.message.chat.id);
    const [, step, id] = String(cb.data || '').split(':');
    const answer = (text) => api.call('answerCallbackQuery', { callback_query_id: cb.id, text }).catch(() => {});
    const keyboard = (kb) => api.call('editMessageReplyMarkup', { chat_id: chatId, message_id: cb.message.message_id, reply_markup: kb }).catch(() => {});
    if (!isOwner(chatId) || !cb.from || String(cb.from.id) !== chatId) return answer('Ruxsat yo\'q');
    const p = accounts.paymentById(id);
    if (!p || p.status !== 'pending') { await answer('Bu to\'lov allaqachon ko\'rib chiqilgan'); return keyboard({ inline_keyboard: [] }); }
    if (step === 'a') { await answer(); return keyboard(askKb(id)); }
    if (step === 'r') { await answer(); return keyboard(whyKb(id)); }
    if (step === 'b') { await answer(); return keyboard(mainKb(id)); }
    if (step === 'y') {
      const done = accounts.confirmPayment(id, 'telegram');
      await answer(done ? 'Tasdiqlandi' : 'Bajarilmadi');
      await keyboard({ inline_keyboard: [] });
      return done ? send(chatId, '✅ <b>' + esc(p.agency) + '</b>: to\'lov tasdiqlandi, tarif ' + day(done.to) + ' gacha ochiq.') : null;
    }
    if (REASONS[step]) {
      const done = accounts.cancelPayment(id, REASONS[step], 'telegram');
      await answer(done ? 'Rad etildi' : 'Bajarilmadi');
      await keyboard({ inline_keyboard: [] });
      return done ? send(chatId, '❌ <b>' + esc(p.agency) + '</b>: to\'lov rad etildi (' + REASON_TXT.uz[REASONS[step]] + ').') : null;
    }
    return answer();
  }

  return { link, onPayment, callback };
}

module.exports = { createPaymentDesk };
