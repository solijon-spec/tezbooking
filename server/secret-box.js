'use strict';

/*
 * Operator kabinetlari parollarini bazada shifrlab saqlash (AES-256-GCM).
 *
 * Kalit (32 bayt) quyidagi tartibda olinadi:
 *   1) .env: OPERATOR_SECRET_KEY=<base64, 32 bayt>   (serverda shu tavsiya etiladi)
 *   2) aks holda fayl: data/operator-secret.key — birinchi ishga tushishda avtomatik yaratiladi (faqat egasi o'qiy oladi)
 * Kalit yo'qolsa, saqlangan operator parollarini ochib bo'lmaydi (qayta kiritish kerak bo'ladi) —
 * shuning uchun baza zaxirasi bilan birga kalitning ham nusxasini xavfsiz joyda saqlang.
 *
 * Shifrlangan qiymat: "v1:<iv>:<tag>:<matn>" (base64). Kalit o'zi hech qachon bazaga yozilmaydi.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const VERSION = 'v1';

function keyFromEnv(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const key = Buffer.from(s, 'base64');
  if (key.length !== 32) throw new Error('OPERATOR_SECRET_KEY must be 32 bytes in base64 (openssl rand -base64 32)');
  return key;
}

function keyFromFile(file) {
  try {
    const key = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
    if (key.length !== 32) throw new Error('operator secret key file is corrupt: ' + file);
    return key;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const key = crypto.randomBytes(32);
  // wx — fayl bor bo'lsa ustidan yozilmaydi (ikki jarayon bir vaqtda yaratsa ham kalit almashib qolmaydi)
  try { fs.writeFileSync(file, key.toString('base64') + '\n', { mode: 0o600, flag: 'wx' }); }
  catch (error) { if (error.code === 'EEXIST') return keyFromFile(file); throw error; }
  return key;
}

function createSecretBox({ key, env = process.env, keyFile } = {}) {
  const k = key || keyFromEnv(env.OPERATOR_SECRET_KEY) || keyFromFile(keyFile || path.resolve(__dirname, '..', 'data', 'operator-secret.key'));
  if (!Buffer.isBuffer(k) || k.length !== 32) throw new Error('secret box key must be 32 bytes');

  function seal(plain) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', k, iv);
    const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
    return [VERSION, iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
  }

  // Ochib bo'lmasa (boshqa kalit, buzilgan qiymat) — null; sabab tashqariga chiqmaydi
  function open(sealed) {
    const p = String(sealed || '').split(':');
    if (p.length !== 4 || p[0] !== VERSION) return null;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(p[1], 'base64'));
      decipher.setAuthTag(Buffer.from(p[2], 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(p[3], 'base64')), decipher.final()]).toString('utf8');
    } catch (error) {
      return null;
    }
  }

  return { seal, open };
}

module.exports = { createSecretBox };
