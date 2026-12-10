'use strict';

/*
 * Owner panel: alohida admin akkauntlari va ikki bosqichli kirish (2FA, TOTP — Google Authenticator va shu kabi ilovalar).
 * Tashqi kutubxonasiz: parol — scrypt (tuz bilan), kod — RFC 6238 (HMAC-SHA1, 30 soniya, 6 raqam).
 */
const crypto = require('crypto');

// ---------- Parol ----------
const SCRYPT = { N: 16384, r: 8, p: 1 };
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(password), salt, 32, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}
function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, salt, key] = parts;
  const want = Buffer.from(key, 'base64');
  let got;
  try { got = crypto.scryptSync(String(password), Buffer.from(salt, 'base64'), want.length, { N: +N, r: +r, p: +p }); }
  catch (e) { return false; }
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
// Login: 3–32 belgi, lotin harflari, raqam, nuqta, chiziqcha. Parol: 10–128 belgi.
const validLogin = (s) => typeof s === 'string' && /^[A-Za-z0-9._-]{3,32}$/.test(s);
const validPassword = (s) => typeof s === 'string' && s.length >= 10 && s.length <= 128;

// ---------- TOTP (RFC 6238) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const s = String(str || '').toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of s) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('bad base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
const newSecret = () => base32Encode(crypto.randomBytes(20));
function codeAt(secret, counter, digits = 6) {
  const key = base32Decode(secret);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}
const counterOf = (ms) => Math.floor(ms / 30000);
// Kod tekshiruvi: joriy va ±1 qadam (soat farqi uchun). Bir marta ishlatilgan qadam qayta qabul qilinmaydi (lastCounter).
// Natija: mos kelgan qadam (counter) yoki null
function verifyCode(secret, code, { now = Date.now(), lastCounter = 0 } = {}) {
  const c = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(c) || !secret) return null;
  const base = counterOf(now);
  for (const d of [0, -1, 1]) {
    const k = base + d;
    if (k <= lastCounter) continue;
    const want = codeAt(secret, k);
    if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(c))) return k;
  }
  return null;
}
const otpauthUri = (login, secret) => 'otpauth://totp/' + encodeURIComponent('TezBooking:' + login) +
  '?secret=' + secret + '&issuer=TezBooking&algorithm=SHA1&digits=6&period=30';

module.exports = { hashPassword, verifyPassword, validLogin, validPassword, base32Encode, base32Decode, newSecret, codeAt, counterOf, verifyCode, otpauthUri };
