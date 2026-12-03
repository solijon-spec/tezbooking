'use strict';

/*
 * To'lov cheklari (rasm): DB yonidagi "receipts" papkada, fayl nomi — to'lov raqami. Saytdan ochiq berilmaydi:
 * faqat owner panel (/api/admin/payments/receipt) va owner'ning Telegramiga yuboriladi.
 * Faqat JPEG / PNG / WEBP, turi fayl ichidagi belgilar bo'yicha tekshiriladi (nomi va e'lon qilingan turiga ishonilmaydi).
 */

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 1200 * 1024;
const MAX_BODY = Math.ceil(MAX_BYTES * 4 / 3) + 4096;      // base64 + JSON
const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

function kindOf(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) return 'png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function createReceipts({ dir }) {
  const NAME = /^[a-f0-9-]{36}\.(jpg|png|webp)$/;
  // image — base64 (data: bosh qismi bilan yoki usiz). Qaytadi: fayl nomi yoki null
  function save(id, image) {
    if (!/^[a-f0-9-]{36}$/.test(String(id)) || typeof image !== 'string') return null;
    const b64 = image.replace(/^data:image\/[a-z]+;base64,/, '');
    if (!b64 || b64.length > MAX_BYTES * 4 / 3 + 8 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
    const buf = Buffer.from(b64, 'base64');
    const kind = kindOf(buf);
    if (!kind || buf.length > MAX_BYTES) return null;
    fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
    const name = id + '.' + kind;
    Object.keys(TYPES).forEach(k => { if (k !== kind) { try { fs.unlinkSync(path.join(dir, id + '.' + k)); } catch (e) { /* yo'q */ } } });
    fs.writeFileSync(path.join(dir, name), buf, { mode: 0o640 });
    return name;
  }
  // Qaytadi: { file, type } yoki null
  function find(name) {
    const m = NAME.exec(String(name || ''));
    if (!m) return null;
    const file = path.join(dir, name);
    return fs.existsSync(file) ? { file, type: TYPES[m[1]] } : null;
  }
  return { save, find };
}

module.exports = { createReceipts, MAX_BODY };
