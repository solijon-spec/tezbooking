'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

test('backup utility creates consistent snapshots for both production databases', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tezbooking-backup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const mainFile = path.join(root, 'tezbooking.db');
  const ownerFile = path.join(root, 'owner-os.db');

  for (const [file, value] of [[mainFile, 'agency-data'], [ownerFile, 'owner-data']]) {
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE sample (value TEXT)');
    db.prepare('INSERT INTO sample (value) VALUES (?)').run(value);
    db.close();
  }

  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'server', 'backup.js')], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { DB_FILE: mainFile, OWNER_DB_FILE: ownerFile })
  });
  assert.strictEqual(result.status, 0, result.stderr);

  const date = new Date().toISOString().slice(0, 10);
  for (const [name, value] of [['tezbooking', 'agency-data'], ['owner-os', 'owner-data']]) {
    const snapshot = path.join(root, 'backups', name + '-' + date + '.db');
    assert.ok(fs.existsSync(snapshot), name + ' snapshot should exist');
    const db = new DatabaseSync(snapshot);
    assert.strictEqual(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.strictEqual(db.prepare('SELECT value FROM sample').get().value, value);
    db.close();
  }
});

test('backup utility reads database paths from the server env file when cron passes none', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tezbooking-backup-env-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const mainFile = path.join(root, 'main.db');
  const ownerFile = path.join(root, 'owner.db');
  for (const file of [mainFile, ownerFile]) {
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE sample (value TEXT)');
    db.close();
  }
  const envFile = path.join(root, 'tezbooking.env');
  fs.writeFileSync(envFile, '# server env\nDB_FILE=' + mainFile + '\nOWNER_DB_FILE="' + ownerFile + '"\nOTHER=1\n');
  const env = Object.assign({}, process.env, { ENV_FILE: envFile });
  delete env.DB_FILE;
  delete env.OWNER_DB_FILE;
  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'server', 'backup.js')], { encoding: 'utf8', env });
  assert.strictEqual(result.status, 0, result.stderr);
  const date = new Date().toISOString().slice(0, 10);
  assert.ok(fs.existsSync(path.join(root, 'backups', 'tezbooking-' + date + '.db')));
  assert.ok(fs.existsSync(path.join(root, 'backups', 'owner-os-' + date + '.db')));
});
