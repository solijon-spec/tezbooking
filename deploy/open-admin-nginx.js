#!/usr/bin/env node
'use strict';
/*
 * deploy/open-admin.sh uchun: nginx sozlamasida panellar va tur firmalar yo'llarini ochish.
 *   node deploy/open-admin-nginx.js /etc/nginx/sites-available/tezbooking
 * - /admin — tur firma paneli, /owner — owner panel (ADMIN_PASSWORD), /api/admin|agency|agent|bookings|events|tariffs — ochiq (HTTPS).
 *   (/api/agent — firma kengaytmasi: token bilan POST qiladi, shuning uchun GET/HEAD cheklovidan tashqarida bo'lishi shart.)
 * - Eski Owner Console (/owner-console, /owner.html, /api/owner) yopiq qoladi (faqat 127.0.0.1).
 * - Ochiq blok har bir "location / {" dan oldin qo'shiladi (certbot'dan keyin bu faqat HTTPS server bloki).
 * - 2026-12-02 gacha ochilgan sozlamada /owner yopiq edi (eski konsol) — shu holat ham yangilanadi.
 * Chiqish kodi: 0 — o'zgartirildi, 3 — allaqachon yangi holatda, 2 — kutilgan qator topilmadi (fayl o'zgarmaydi).
 */
const fs = require('fs');

const MARK = '# tezbooking: open-admin';
// Boshlang'ich (setup.sh) holat: hamma panel va firma yo'llari yopiq
const OLD = 'location ~ ^/(?:owner(?:\\.html)?|admin(?:\\.html)?|js/admin\\.js|api/(?:owner|admin|agency|agent|bookings|events|tariffs))(?:/|$) {';
// 2026-12-02 gacha open-admin natijasi: /owner (eski konsol) yopiq
const PREV = 'location ~ ^/(?:owner(?:\\.html)?|api/owner)(?:/|$) {';
// Hozirgi: faqat eski konsol yopiq, /owner — owner panel
const NEW = 'location ~ ^/(?:owner-console|owner\\.html|api/owner)(?:/|$) {';
const BLOCK = `
    ${MARK} — tur firma paneli (/admin), owner panel (/owner) va firma API'si (HTTPS)
    location ~ ^/(?:admin(?:\\.html)?|owner|js/admin\\.js|api/(?:admin|agency|agent|bookings|events|tariffs))(?:/|$) {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 180s;
        proxy_buffering off;
    }
`;

function openAdmin(conf) {
  if (conf.includes(MARK)) {
    if (conf.includes(NEW)) return { code: 3, conf };
    if (!conf.includes(PREV)) return { code: 2, conf };
    return { code: 0, conf: conf.split(PREV).join(NEW) };
  }
  if (!conf.includes(OLD)) return { code: 2, conf };
  let out = conf.split(OLD).join(NEW);
  out = out.replace(/\n[ \t]*location \/ \{/g, (m) => BLOCK + m);
  return { code: 0, conf: out };
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file) { console.error('usage: node deploy/open-admin-nginx.js <nginx-file>'); process.exit(1); }
  const r = openAdmin(fs.readFileSync(file, 'utf8'));
  if (r.code === 0) fs.writeFileSync(file, r.conf);
  process.exit(r.code);
}

module.exports = { openAdmin, MARK, OLD, PREV, NEW };
