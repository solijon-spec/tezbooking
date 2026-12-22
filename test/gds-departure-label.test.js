'use strict';
// GDS (muntazam reys) paket kartasida ham jo'nash kuni ko'rinadi: operator reys vaqtini bermaydi, kun — tur sanasidan (2026-12-22)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

test('dep_line_gds matni uchala tilda bor va kunni ko\'rsatadi', () => {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'i18n.js'), 'utf8'), ctx);
  for (const lang of ['uz', 'ru', 'en']) {
    const s = ctx.window.I18N.S[lang].dep_line_gds;
    assert.ok(s, lang);
    assert.match(s, /\{from\}/, lang);
    assert.match(s, /\{d\}/, lang);
  }
});

test('karta: reys sanasi yo\'q GDS paketda sanasiz "uchish" emas, dep_line_gds ishlatiladi', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
  assert.match(src, /o\.gds && depOf\(o\) == null && \(o\.depDate \|\| o\.checkIn \|\| o\.searchDate\)\s*\?\s*t\('dep_line_gds', \{ from: depFrom\(state\.from\), d: fmtDay\(o\.depDate \|\| o\.checkIn/);
});
