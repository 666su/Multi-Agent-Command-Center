import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertProfileIsolation } from '../src/browser.js';

function fixture(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-profiles-'));
  const data = path.join(base, 'data');
  fs.mkdirSync(data);
  const rows = [{ id: 'a', profile_dir: null }, { id: 'b', profile_dir: null }];
  const db = { prepare() { return { all: () => rows }; } };
  try { fn(base, data, rows, db); }
  finally { fs.rmSync(base, { recursive: true, force: true }); }
}

test('different accounts receive distinct stable managed profiles', () => fixture((base, data, rows, db) => {
  const a = assertProfileIsolation(db, data, 'a', null);
  const b = assertProfileIsolation(db, data, 'b', null);
  assert.notEqual(a, b);
  assert.equal(a, assertProfileIsolation(db, data, 'a', a));
  assert.throws(() => assertProfileIsolation(db, data, 'b', a), /managed profiles directory/);
  assert.throws(() => assertProfileIsolation(db, data, null, path.dirname(a)), /managed profiles directory/);
}));

test('shared and nested custom profiles are refused, siblings allowed', () => fixture((base, data, rows, db) => {
  const custom = path.join(base, 'custom');
  rows[0].profile_dir = custom;
  assert.throws(() => assertProfileIsolation(db, data, 'b', custom), /another account/);
  assert.throws(() => assertProfileIsolation(db, data, 'b', path.join(custom, 'nested')), /another account/);
  assert.throws(() => assertProfileIsolation(db, data, 'b', base), /managed profiles directory|another account/);
  assert.doesNotThrow(() => assertProfileIsolation(db, data, 'b', path.join(base, 'custom-b')));
}));

test('symlink aliases and redirected managed profiles are refused', () => fixture((base, data, rows, db) => {
  const custom = path.join(base, 'custom');
  const alias = path.join(base, 'alias');
  fs.mkdirSync(custom);
  fs.symlinkSync(custom, alias, 'junction');
  rows[0].profile_dir = custom;
  assert.throws(() => assertProfileIsolation(db, data, 'b', alias), /another account/);
  const root = path.join(data, 'browser-profiles');
  fs.mkdirSync(root);
  fs.symlinkSync(custom, path.join(root, 'b'), 'junction');
  assert.throws(() => assertProfileIsolation(db, data, 'b', null), /account-specific location/);
}));

test('account API rejects profile collisions before launching a browser', async () => {
  const { createApp } = await import('../src/server.js');
  const { DatabaseSync } = await import('node:sqlite');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-profile-api-'));
  const dataDir = path.join(base, 'data');
  const app = await createApp({ dataDir, workspaceRoot: path.join(base, 'workspace') });
  try {
    const { port } = await app.listen(0, '127.0.0.1');
    async function request(method, route, payload) {
      const res = await fetch('http://127.0.0.1:' + port + route, {
        method, headers: {'Content-Type':'application/json'},
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });
      return { status: res.status, body: await res.json() };
    }
    const custom = path.join(base, 'profile');
    const first = await request('POST', '/api/accounts', {platform:'muse', name:'A', profileDir:custom});
    assert.equal(first.status, 200);
    const duplicate = await request('POST', '/api/accounts', {platform:'muse', name:'Duplicate', profileDir:custom});
    assert.equal(duplicate.status, 400);
    assert.match(duplicate.body.error, /conflicts with another account/);
    const second = await request('POST', '/api/accounts', {platform:'muse', name:'B'});
    assert.equal(second.status, 200);
    const patch = await request('PATCH', '/api/accounts/' + second.body.id, {profileDir:custom});
    assert.equal(patch.status, 400);
    const list = await request('GET', '/api/accounts');
    assert.equal(list.body.length, 2);
    // Simulate a legacy shared directory already stored in the database.
    const db = new DatabaseSync(path.join(dataDir, 'command-center.db'));
    try { db.prepare('UPDATE accounts SET profile_dir=? WHERE id=?').run(custom, second.body.id); }
    finally { db.close(); }
    const blocked = await request('POST', '/api/accounts/' + second.body.id + '/open', {});
    assert.equal(blocked.status, 400);
    assert.match(blocked.body.error, /conflicts with another account/);
  } finally {
    await app.close();
    fs.rmSync(base, {recursive:true,force:true});
  }
});
