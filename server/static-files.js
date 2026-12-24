'use strict';

/*
 * Sayt tarqatadigan fayllar — faqat ruxsat etilgan ro'yxat (2026-12-06 audit).
 * Oldin server faqat ayrim papkalarni (server/, data/, node_modules/, yashirin fayllar) taqiqlardi — qolgan hamma narsa
 * ochiq edi: deploy/ (server sozlash skriptlari va DEPLOY.md), test/, README.md, package.json va deploy papkasiga tasodifan
 * tushgan har qanday arxiv yoki xizmat fayli. Endi faqat quyidagilar beriladi:
 *   - ildizdagi sayt sahifalari (PAGES),
 *   - css/, js/, images/ ichidagi fayllar — faqat sayt fayli kengaytmalari bilan (ASSET_EXT).
 */

const PAGES = new Set(['index.html', 'admin.html', 'kabinet.html', 'landing.html', 'owner.html', 'owner-demo.html', 'voice.html']);
const DIRS = new Set(['css', 'js', 'images']);
const ASSET_EXT = /\.(css|js|png|jpe?g|svg|webp|gif|ico|woff2?)$/i;

// parts — URL yo'lining bo'laklari (decode qilingan, bo'sh bo'laklarsiz)
function isPublicPath(parts) {
  if (!Array.isArray(parts) || !parts.length) return false;
  if (parts.some(p => !p || p.startsWith('.') || p.includes('\\') || p.includes('\0'))) return false;
  if (parts.length === 1) return PAGES.has(parts[0]);
  return DIRS.has(parts[0]) && ASSET_EXT.test(parts[parts.length - 1]);
}

module.exports = { isPublicPath, PAGES, DIRS };
