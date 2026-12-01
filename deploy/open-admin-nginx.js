#!/usr/bin/env node
'use strict';
/*
 * deploy/open-admin.sh uchun: nginx sozlamasida admin panel va tur firmalar yo'llarini ochish.
 *   node deploy/open-admin-nginx.js /etc/nginx/sites-available/tezbooking
 * - Owner konsoli (/owner, /api/owner) yopiq qoladi (faqat 127.0.0.1).
 * - admin, js/admin.js, api/admin|agency|bookings|events|tariffs uchun alohida blok har bir "location / {" dan oldin qo'shiladi
 *   (certbot'dan keyin bu faqat HTTPS server bloki; HTTP blok HTTPS'ga yo'naltiradi).
 * Chiqish kodi: 0 — o'zgartirildi, 3 — allaqachon ochilgan, 2 — kutilgan qator topilmadi (fayl o'zgarmaydi).
 */
const fs = require('fs');

const MARK = '# tezbooking: open-admin';
const OLD = 'location ~ ^/(?:owner(?:\\.html)?|admin(?:\\.html)?|js/admin\\.js|api/(?:owner|admin|agency|bookings|events|tariffs))(?:/|$) {';
const NEW = 'location ~ ^/(?:owner(?:\\.html)?|api/owner)(?:/|$) {';
const BLOCK = `
    ${MARK} — admin panel va tur firmalar (HTTPS)
    location ~ ^/(?:admin(?:\\.html)?|js/admin\\.js|api/(?:admin|agency|bookings|events|tariffs))(?:/|$) {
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
  if (conf.includes(MARK)) return { code: 3, conf };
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

module.exports = { openAdmin, MARK, OLD };
