#!/usr/bin/env node
'use strict';
/*
 * Sir skaneri (paketsiz). Topilgan qiymat HECH QACHON chiqarilmaydi: faqat fayl, qator, tur va sha256 barmoq izi (8 belgi).
 *
 *   node scripts/secret-scan.js --staged     commit oldidan: indeksdagi (git add qilingan) fayllar
 *   node scripts/secret-scan.js              Git kuzatayotgan barcha joriy fayllar (CI)
 *   node scripts/secret-scan.js --history    barcha branch/tag'lardagi har bir fayl versiyasi (CI, fetch-depth: 0)
 *
 * Topilsa — chiqish kodi 1. Nimalar qidiriladi:
 *   - aniq kalit turlari: Anthropic/OpenAI, Telegram bot tokeni, GitHub tokeni, AWS/Google kaliti, Slack, Stripe, private key bloki;
 *   - .env uslubidagi maxfiy o'zgaruvchilarga yozilgan haqiqiy qiymat (ANTHROPIC_API_KEY=..., OPERATOR_*_PASSWORD=... va h.k.);
 *   - yuklanmasligi kerak bo'lgan fayllar: .env, kalit/sertifikat, baza, zaxira, arxiv.
 * Testdagi soxta qiymatlar: qiymatda "fake", "dummy", "example", "placeholder", "test-only" bo'lsa yoki qatorda
 * "secret-scan: allow" izohi bo'lsa — o'tkaziladi.
 */
const { execFileSync } = require('child_process');
const crypto = require('crypto');

const B = '-----BEGIN';   // manba kodining o'zi topilmasin
const RULES = [
  ['anthropic_key', /sk-ant-[A-Za-z0-9_-]{20,}/g],
  ['openai_key', /\bsk-(?:proj-)?[A-Za-z0-9]{32,}/g],
  ['telegram_bot_token', /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}/g],
  ['github_token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g],
  ['aws_access_key', /\bAKIA[0-9A-Z]{16}\b/g],
  ['google_api_key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['slack_token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['stripe_live_key', /\b[sr]k_live_[A-Za-z0-9]{20,}/g],
  ['private_key', new RegExp(B + ' (?:[A-Z]+ )*PRIVATE KEY-----', 'g')]
];
// .env uslubidagi maxfiy o'zgaruvchilar (nomi ma'lum) — qiymat bo'sh yoki o'rinbosar bo'lmasa topilma
const ENV_SECRET = /^[ \t]*(?:export[ \t]+)?((?:ANTHROPIC|AGENT_LLM|OPENAI)_API_KEY|TELEGRAM_BOT_TOKEN|ADMIN_PASSWORD|OWNER_PASSWORD_HASH|OPERATOR_SECRET_KEY|DEPLOY_SSH_KEY|OPERATOR_[A-Z0-9_]+_(?:PASSWORD|LOGIN|CONTRACT|TOKEN))[ \t]*=[ \t]*([^\r\n]*)$/gm;
const PLACEHOLDER = /^(?:["']{2}$|\.\.\.|<[^>]*>|\$\{?[A-Za-z_]|\$\(|x{3,}|change_?me|your[_-]|sk-ant-\.\.\.|\*+)/i;
const FAKE_MARK = /fake|dummy|example|placeholder|test[-_]?only/i;
const ALLOW_LINE = /secret-scan:\s*allow/;
// Yuklanmasligi kerak bo'lgan fayllar
const BAD_FILE = /(^|\/)(\.env(?!\.example$)(\.[^/]*)?|[^/]*\.(pem|key|p12|pfx|db|db-wal|db-shm|sqlite3?|dump|bak|tgz|tar|zip|sql\.gz)|id_(rsa|ed25519|ecdsa)|known_hosts|authorized_keys)$|(^|\/)(data|backups)\//i;
const BINARY = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|pdf)$/i;

const fp = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8);
const git = (args) => execFileSync('git', args, { maxBuffer: 1 << 30 });

function scanText(text, file) {
  const found = [];
  const lines = text.split('\n');
  const lineAt = (i) => text.slice(0, i).split('\n').length;
  const skip = (value, idx) => FAKE_MARK.test(value) || ALLOW_LINE.test(lines[lineAt(idx) - 1] || '');
  for (const [type, re] of RULES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) if (!skip(m[0], m.index)) found.push({ file, line: lineAt(m.index), type, fp: fp(m[0]) });
  }
  ENV_SECRET.lastIndex = 0;
  let m;
  while ((m = ENV_SECRET.exec(text))) {
    const raw = m[2].replace(/\s+#.*$/, '').trim();
    const value = raw.replace(/^(["'])(.*)\1$/, '$2');
    if (!value || PLACEHOLDER.test(raw) || skip(value, m.index)) continue;
    found.push({ file, line: lineAt(m.index), type: 'env_secret:' + m[1], fp: fp(value) });
  }
  return found;
}

function report(found, label) {
  if (!found.length) { console.log('secret-scan: ' + label + ' — sir topilmadi'); return 0; }
  console.error('secret-scan: ' + label + ' — ' + found.length + ' ta topilma (qiymatlar ko\'rsatilmaydi):');
  for (const f of found) console.error('  ' + f.file + (f.line ? ':' + f.line : '') + (f.commit ? ' @' + f.commit : '') + '  ' + f.type + (f.fp ? '  fp=' + f.fp : ''));
  console.error('Sirni fayldan olib tashlang va serverning maxfiy sozlamalariga (.env, /etc/tezbooking.env) qo\'ying.');
  console.error('Agar bu soxta test qiymati bo\'lsa: qiymatga "fake" qo\'shing yoki qatorga "secret-scan: allow" izohini yozing.');
  return 1;
}

function scanFiles(files, read, label) {
  const found = [];
  for (const file of files) {
    if (BAD_FILE.test(file)) { found.push({ file, type: 'forbidden_file' }); continue; }
    if (BINARY.test(file)) continue;
    let text;
    try { text = read(file); } catch (e) { continue; }
    if (text.includes('\0')) continue;
    found.push(...scanText(text, file));
  }
  return report(found, label);
}

function main(argv) {
  if (argv.includes('--staged')) {
    const files = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']).toString().split('\0').filter(Boolean);
    return scanFiles(files, (f) => git(['show', ':' + f]).toString('utf8'), 'commit uchun tayyorlangan fayllar');
  }
  if (argv.includes('--history')) {
    const seen = new Map();
    for (const l of git(['rev-list', '--all', '--objects']).toString().split('\n')) {
      const i = l.indexOf(' ');
      if (i > 0 && !seen.has(l.slice(0, i))) seen.set(l.slice(0, i), l.slice(i + 1));
    }
    const kinds = git(['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)', '--batch-all-objects']).toString().split('\n');
    const found = [];
    for (const k of kinds) {
      const [id, type, size] = k.split(' ');
      if (type !== 'blob' || !seen.has(id)) continue;
      const file = seen.get(id);
      if (BAD_FILE.test(file)) { found.push({ file, commit: 'blob ' + id.slice(0, 10), type: 'forbidden_file' }); continue; }
      if (BINARY.test(file) || +size > 20e6) continue;
      const text = git(['cat-file', 'blob', id]).toString('utf8');
      if (text.includes('\0')) continue;
      for (const f of scanText(text, file)) found.push(Object.assign(f, { commit: 'blob ' + id.slice(0, 10) }));
    }
    return report(found, 'Git tarixi (barcha branch va tag\'lar)');
  }
  const files = git(['ls-files', '-z']).toString().split('\0').filter(Boolean);
  const fs = require('fs');
  return scanFiles(files, (f) => fs.readFileSync(f, 'utf8'), 'joriy fayllar');
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { scanText, BAD_FILE };
