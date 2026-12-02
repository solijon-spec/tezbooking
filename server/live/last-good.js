'use strict';

/*
 * Operatorlarning oxirgi muvaffaqiyatli natijalari (operator bloklaganda / javob bermaganda ko'rsatish uchun).
 * Xotirada (tez) + ixtiyoriy SQLite faylda (data/live-last-good.db) — server qayta ishga tushganda (deploy) yo'qolmaydi.
 * Kalit: tur + operator (yoki firma kabineti) + aniq so'rov. maxAgeMs dan eski yozuvlar o'chiriladi.
 * Bitta yozuvda eng ko'pi KEEP ta paket (jonli natija bilan bir xil; narx bo'yicha saralangan — eng arzonlari birinchi).
 */

const fs = require('fs');
const path = require('path');

// Bitta qidiruvda operator beradigan hamma paket saqlanadi (jonli qidiruv bilan bir xil — LIVE_PER_OPERATOR, sukut 2000).
// (2026-12-02: 400 edi — bazadan berilganda Pegas 1100 o'rniga 400 paket ko'rsatardi; eng arzonlari qolardi, lekin ro'yxat to'liq emas edi)
const KEEP = Math.max(100, Math.min(5000, Number(process.env.LIVE_PER_OPERATOR) || 2000));
const MEMORY = 80;               // xotirada ko'pi bilan shuncha yozuv (har biri ~1 MB gacha), qolgani — faylda

function createLastGood({ file = null, maxAgeMs = 24 * 3600000, now = Date.now } = {}) {
  const mem = new Map();
  let db = null;
  if (file) {
    try {
      const { DatabaseSync } = require('node:sqlite');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      db = new DatabaseSync(file);
      db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000;'
        + 'CREATE TABLE IF NOT EXISTS last_good (k TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL);'
        + 'CREATE INDEX IF NOT EXISTS last_good_at ON last_good(at);');
      // nk — "yaqin" kalit (sanasiz): boshqa kunlar uchun olingan paketlardan ham foydalanish uchun
      try { db.exec('ALTER TABLE last_good ADD COLUMN nk TEXT'); } catch (e) { /* ustun bor */ }
      db.exec('CREATE INDEX IF NOT EXISTS last_good_nk ON last_good(nk, at);');
    } catch (e) { db = null; /* fayl ochilmasa — faqat xotirada */ }
  }
  let prunedAt = 0;
  function prune() {
    const t = now();
    if (!db || t - prunedAt < 3600000) return;
    prunedAt = t;
    try { db.prepare('DELETE FROM last_good WHERE at < ?').run(t - maxAgeMs); } catch (e) { /* keyingi safar */ }
  }
  prune();

  function remember(k, v) {
    mem.delete(k);
    mem.set(k, v);
    if (mem.size > MEMORY) mem.delete(mem.keys().next().value);
  }

  function set(k, value, nk = null) {
    const v = Object.assign({}, value, { offers: (value.offers || []).slice(0, KEEP), nk });
    remember(k, v);
    if (!db) return;
    try {
      db.prepare('INSERT INTO last_good (k, at, data, nk) VALUES (?, ?, ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, data = excluded.data, nk = excluded.nk')
        .run(k, v.at, JSON.stringify(v), nk);
    } catch (e) { /* yozilmasa — xotirada bor */ }
    prune();
  }

  function get(k) {
    let v = mem.get(k);
    if (!v && db) {
      try {
        const row = db.prepare('SELECT at, data FROM last_good WHERE k = ?').get(k);
        if (row) { v = JSON.parse(row.data); remember(k, v); }
      } catch (e) { v = null; }
    }
    if (!v || now() - v.at > maxAgeMs) return null;
    return v;
  }

  // Bir xil "yaqin" kalitli yozuvlar (boshqa sanalar), yangilari birinchi
  function near(nk, limit = 12) {
    if (!nk) return [];
    const t = now();
    if (!db) {
      return [...mem.values()].filter(v => v.nk === nk && t - v.at <= maxAgeMs).sort((a, b) => b.at - a.at).slice(0, limit);
    }
    try {
      return db.prepare('SELECT data FROM last_good WHERE nk = ? AND at >= ? ORDER BY at DESC LIMIT ?').all(nk, t - maxAgeMs, limit)
        .map(row => JSON.parse(row.data));
    } catch (e) { return []; }
  }

  function close() { try { if (db) db.close(); } catch (e) { /* yopilgan */ } db = null; }

  return { get, set, near, close };
}

module.exports = { createLastGood };
