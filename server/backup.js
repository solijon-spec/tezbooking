#!/usr/bin/env node
/*
 * TezBooking — ikkala bazaning zaxira nusxasi (server ishlab turganda ham xavfsiz: SQLite "VACUUM INTO").
 *   node server/backup.js -> DB_FILE va OWNER_DB_FILE uchun kunlik snapshotlar (oxirgi 14 tasi saqlanadi)
 * Server o'rnatilganda har kuni 03:17 da avtomatik ishlaydi (/etc/cron.d/tezbooking-backup).
 * Qayta tiklash: serverni to'xtating, zaxira faylni baza fayli o'rniga nusxalang.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const KEEP = 14;

// Server bilan bir xil bazani zaxiralash (2026-12-06 audit): server DB_FILE/OWNER_DB_FILE'ni systemd orqali
// /etc/tezbooking.env dan, keyin loyiha .env'idan oladi. Cron'dan ishga tushganda bu o'zgaruvchilar bo'lmasa, oldin
// skript data/ ichidagi boshqa (bo'sh yoki eski) faylni qidirardi. Endi tartib: aniq berilgan env > ENV_FILE
// (standart /etc/tezbooking.env, o'qib bo'lsa) > loyiha .env > data/ (lokal ishga tushirish).
function loadEnv(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(DB_FILE|OWNER_DB_FILE|OPERATOR_SECRET_KEY)\s*=\s*(.*?)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let value = m[2];
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '');
    process.env[m[1]] = value;
  }
}
loadEnv(process.env.ENV_FILE || '/etc/tezbooking.env');
loadEnv(path.join(ROOT, '.env'));
const databases = [
  { name: 'tezbooking', file: path.resolve(ROOT, process.env.DB_FILE || 'data/tezbooking.db') },
  { name: 'owner-os', file: path.resolve(ROOT, process.env.OWNER_DB_FILE || 'data/owner-os.db') }
];
if (new Set(databases.map(database => database.file)).size !== databases.length) {
  console.error('DB_FILE and OWNER_DB_FILE must be separate.');
  process.exit(1);
}

for (const database of databases) {
  if (!fs.existsSync(database.file)) {
    console.error('Baza topilmadi: ' + database.file);
    process.exitCode = 1;
    continue;
  }
  const dir = path.join(path.dirname(database.file), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const pattern = new RegExp('^' + database.name + '-\\d{4}-\\d{2}-\\d{2}\\.db$');
  const out = path.join(dir, database.name + '-' + new Date().toISOString().slice(0, 10) + '.db');
  try { fs.unlinkSync(out); } catch (error) { if (error.code !== 'ENOENT') throw error; }

  const db = new DatabaseSync(database.file);
  try {
    db.exec("VACUUM INTO '" + out.replace(/'/g, "''") + "'");
  } finally {
    db.close();
  }

  // Zaxirada parol xeshlari va shifrlangan operator parollari bor — faqat server foydalanuvchisi o'qiy oladi
  try { fs.chmodSync(out, 0o640); } catch (error) { /* Windows */ }

  const old = fs.readdirSync(dir).filter(file => pattern.test(file)).sort().slice(0, -KEEP);
  old.forEach(file => fs.unlinkSync(path.join(dir, file)));
  console.log(new Date().toISOString() + '  zaxira: ' + out + ' (' + Math.round(fs.statSync(out).size / 1024) + ' KB)' + (old.length ? ', eskirgan o\'chirildi: ' + old.length : ''));
}

// Operator parollarini shifrlash kaliti (server/secret-box.js): u yo'qolsa bazadagi firmalarning operator parollarini ochib bo'lmaydi.
// .env da OPERATOR_SECRET_KEY bo'lmasa — kalit DB_FILE yonidagi faylda; zaxiraga nusxasi (faqat egasi o'qiydi) olinadi.
const keyFile = path.join(path.dirname(databases[0].file), 'operator-secret.key');
if (fs.existsSync(keyFile)) {
  const copy = path.join(path.dirname(keyFile), 'backups', 'operator-secret.key');
  const same = fs.existsSync(copy) && fs.readFileSync(copy).equals(fs.readFileSync(keyFile));
  if (!same) {
    fs.copyFileSync(keyFile, copy);
    console.log(new Date().toISOString() + '  zaxira: operator kaliti nusxalandi');
  }
  try { fs.chmodSync(copy, 0o600); } catch (error) { /* Windows */ }
}
