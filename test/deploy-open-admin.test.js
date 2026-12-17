'use strict';

// deploy/open-admin.sh → open-admin-nginx.js: certbot'dan keyingi nginx sozlamasida admin va tur firmalar yo'llarini ochish
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { openAdmin, MARK, OLD, PREV, NEW } = require('../deploy/open-admin-nginx');

// certbot --nginx dan keyingi ko'rinish: HTTPS blok (shablon tanasi) + HTTP -> HTTPS yo'naltirish bloki
function certbotLike() {
  const tpl = fs.readFileSync(path.join(__dirname, '..', 'deploy', 'nginx-domain.conf.template'), 'utf8').replace(/\r\n/g, '\n')
    .replace(/__DOMAIN__/g, 'tezbooking.uz')
    .replace('    listen 80;\n    listen [::]:80;', '    listen [::]:443 ssl ipv6only=on;\n    listen 443 ssl;\n    ssl_certificate /etc/letsencrypt/live/tezbooking.uz/fullchain.pem;');
  return tpl + '\nserver {\n    if ($host = tezbooking.uz) {\n        return 301 https://$host$request_uri;\n    }\n    listen 80;\n    server_name tezbooking.uz;\n    return 404;\n}\n';
}

test('open-admin: admin and agency routes become public over HTTPS, owner stays loopback-only', () => {
  const before = certbotLike();
  assert.ok(before.includes(OLD), 'template still has the restricted line the script expects');
  const r = openAdmin(before);
  assert.strictEqual(r.code, 0);
  const conf = r.conf;

  assert.ok(!conf.includes(OLD));
  assert.ok(conf.includes(NEW + '\n        allow 127.0.0.1;\n        allow ::1;\n        deny all;'), 'old owner console stays loopback-only');
  assert.ok(!/location ~ \^\/\(\?:owner\(\?:/.test(conf), '/owner (owner panel) is no longer restricted');
  assert.strictEqual(conf.split(MARK).length - 1, 1, 'one public block (only the HTTPS server has "location /")');
  const block = conf.slice(conf.indexOf(MARK), conf.indexOf('location / {'));
  assert.ok(block.includes('api/(?:admin|agency|agent|bookings|events|tariffs)'));
  assert.ok(block.includes('admin(?:\\.html)?|owner|js/admin\\.js'));
  assert.ok(!/deny all|owner-console|api\/owner/.test(block), 'public block has no deny and no old console paths');
  assert.ok(block.includes('|owner|'), 'owner panel page is public');
  assert.ok(block.includes('proxy_set_header Host $host;'), 'nginx variables are kept literally');
  assert.ok(conf.indexOf(MARK) > conf.indexOf('listen 443 ssl;') && conf.indexOf(MARK) < conf.indexOf('listen 80;'), 'inserted into the HTTPS server block');
  // GET-only qoidasi umumiy sahifalar uchun qoladi
  assert.ok(conf.includes('if ($request_method !~ ^(GET|HEAD)$) { return 403; }'));

  assert.strictEqual(openAdmin(conf).code, 3, 'second run changes nothing');
  assert.strictEqual(openAdmin('server { location / { } }').code, 2, 'unknown config is left untouched');
});

test('open-admin: a server opened before 2026-12-02 (/owner restricted) is upgraded so /owner becomes the owner panel', () => {
  const prev = openAdmin(certbotLike()).conf.split(NEW).join(PREV);   // eski natijani taqlid qilamiz
  assert.ok(prev.includes(PREV) && prev.includes(MARK));
  const r = openAdmin(prev);
  assert.strictEqual(r.code, 0);
  assert.ok(r.conf.includes(NEW) && !r.conf.includes(PREV));
  assert.strictEqual(r.conf.split(MARK).length - 1, 1, 'public block not duplicated');
  assert.strictEqual(openAdmin(r.conf).code, 3);
});

test('open-admin.sh: refuses without HTTPS or a strong admin password, backs up first, uses LF endings', () => {
  const sh = fs.readFileSync(path.join(__dirname, '..', 'deploy', 'open-admin.sh'), 'utf8');
  assert.ok(!sh.includes('\r\n'), 'LF line endings (bash on the server)');
  const at = (s) => sh.indexOf(s);
  assert.ok(at("listen 443") > 0 && at("listen 443") < at('cp -a "$ENVF"'), 'HTTPS check before any change');
  assert.ok(at('-lt 12') > 0 && at('-lt 12') < at('cp -a "$ENVF"'), 'password length check before any change');
  assert.ok(at('cp -a "$ENVF"') < at('set_env ADMIN_PORT 0'), 'backup before editing env');
  assert.ok(at("trap 'restore' ERR") < at('\nnginx -t\n'), 'nginx -t failure restores the backup');
  assert.ok(/node "\$SRC\/open-admin-nginx\.js" "\$NGX" \|\| rc=\$\?/.test(sh), 'exit code 3 does not trigger the ERR trap');
  assert.ok(sh.includes('set_env COOKIE_SECURE 1'));
});
