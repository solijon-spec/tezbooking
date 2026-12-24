'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isPublicPath } = require('../server/static-files');

const parts = (p) => p.split('/').filter(Boolean);

test('static: only site pages and css/js/images assets are public', () => {
  for (const ok of ['/index.html', '/kabinet.html', '/landing.html', '/admin.html', '/js/app.js', '/css/styles.css',
    '/css/landing/landing.css', '/images/logo.png', '/images/screens/search.png', '/images/hotel-spa.jpg']) {
    assert.equal(isPublicPath(parts(ok)), true, ok);
  }
  for (const bad of ['/DEPLOY.md', '/README.md', '/package.json', '/.env', '/.env.example', '/.git/config',
    '/deploy/setup.sh', '/deploy/DEPLOY.md', '/test/bookings.test.js', '/server/server.js', '/data/tezbooking.db',
    '/node_modules/x/index.js', '/js/.hidden.js', '/js/app.js.map.bak', '/css/backup.zip', '/images/dump.sql',
    '/js/../server/db.js', '/index.html/x', '/', '']) {
    assert.equal(isPublicPath(parts(bad)), false, bad);
  }
});

test('static: every asset referenced by the site pages is allowed', () => {
  const root = path.join(__dirname, '..');
  for (const page of ['index.html', 'kabinet.html', 'landing.html', 'admin.html', 'owner.html', 'voice.html']) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    const refs = [...html.matchAll(/(?:href|src)="([^"#:]+?)(?:\?[^"]*)?"/g)].map(m => m[1])
      .filter(r => /\.(css|js|png|jpe?g|svg|webp|ico)$/i.test(r));
    for (const r of refs) {
      if (!fs.existsSync(path.join(root, r.replace(/^\//, '')))) continue;
      assert.equal(isPublicPath(parts(r)), true, page + ' → ' + r);
    }
  }
});
