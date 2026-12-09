'use strict';

// Operator sahifasi chala kelsa (shaharlar yoki davlatlar ro'yxati bo'sh) — "uchmaydi" / "sotmaydi" deb yozib qo'yilmaydi
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'live', 'samo.js'), 'utf8').replace(/\r\n/g, '\n');

test('an empty city or country list is an error, never a cached "does not sell"', () => {
  const states = src.slice(src.indexOf('async function states('), src.indexOf('function parseTowns('));
  assert.ok(states.indexOf('if (!st.length) throw incomplete();') > 0);
  assert.ok(states.indexOf('if (!st.length)') < states.indexOf('metaCache.set'), 'checked before caching');
  const dep = src.slice(src.indexOf('async function departure('), src.indexOf('const shiftIso'));
  // Bo'sh shaharlar ro'yxati: sessiya tashlanadi; kirish formasi bo'lsa — "login kerak", aks holda chala sahifa (xato), keshga yozilmaydi
  assert.ok(/if \(!s\.towns\.length\) \{\s*sessions\.delete\(.*\);[\s\S]*?if \(s\.loginWall\) throw authError\('LIVE_AUTH_REQUIRED'\);\s*throw incomplete\(\);\s*\}/.test(dep));
});
