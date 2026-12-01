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

  const old = fs.readdirSync(dir).filter(file => pattern.test(file)).sort().slice(0, -KEEP);
  old.forEach(file => fs.unlinkSync(path.join(dir, file)));
  console.log(new Date().toISOString() + '  zaxira: ' + out + ' (' + Math.round(fs.statSync(out).size / 1024) + ' KB)' + (old.length ? ', eskirgan o\'chirildi: ' + old.length : ''));
}
