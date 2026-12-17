import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/server.js';
import { unprotectSecret } from '../src/vault.js';

async function startApp() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-api-'));
  const dataDir = path.join(base, 'data');
  const workspaceRoot = path.join(base, 'workspace');
  const app = await createApp({ dataDir, workspaceRoot, dshPath: 'C:\\nonexistent\\dsh.cmd' });
  const { port } = await app.listen(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${port}`;
  return { app, base, dataDir, workspaceRoot, baseUrl };
}

async function req(baseUrl, pathname, { method = 'GET', body } = {}) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${pathname}`, init);
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { status: res.status, data };
}

test('API: account CRUD, DPAPI secrets, task queue and audit', async () => {
  const ctx = await startApp();
  const { baseUrl, app, base, dataDir } = ctx;
  try {
    let r = await req(baseUrl, '/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, true);

    r = await req(baseUrl, '/api/platforms');
    assert.equal(r.status, 200);
    assert.ok(r.data.some((p) => p.id === 'dsh' && p.status === 'verified'));

    // create account
    r = await req(baseUrl, '/api/accounts', {
      method: 'POST',
      body: {
        platform: 'muse', name: 'Muse-01', authMethod: 'browser-profile', notes: '主力账号',
        groups: ['主力'], tags: ['测试'], profileDir: 'C:\\profiles\\muse01',
      },
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const accountId = r.data.id;
    assert.equal(r.data.platform, 'muse');
    assert.equal(r.data.status, 'disconnected');
    assert.deepEqual(r.data.groups, ['主力']);

    // secret: write, list names, never return value
    const secretValue = 'sk-supersecret-1234567890abcdef';
    r = await req(baseUrl, `/api/accounts/${accountId}/secrets`, { method: 'POST', body: { name: 'api_key', value: secretValue } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.some((s) => s.name === 'api_key'));
    assert.equal(JSON.stringify(r.data).includes(secretValue), false);

    r = await req(baseUrl, '/api/accounts');
    assert.equal(JSON.stringify(r.data).includes(secretValue), false);
    const listed = r.data.find((a) => a.id === accountId);
    assert.deepEqual(listed.secretNames, ['api_key']);

    // DB stores ciphertext only, decryptable by DPAPI
    const db = new DatabaseSync(path.join(dataDir, 'command-center.db'));
    const row = db.prepare('SELECT ciphertext FROM secrets WHERE account_id = ?').get(accountId);
    assert.ok(row?.ciphertext);
    assert.equal(row.ciphertext.includes(secretValue), false);
    assert.equal(unprotectSecret(row.ciphertext), secretValue);
    const auditRows = db.prepare('SELECT detail FROM audit_log').all();
    assert.equal(auditRows.some((a) => String(a.detail || '').includes(secretValue)), false);
    db.close();

    // health check for browser-profile account
    r = await req(baseUrl, `/api/accounts/${accountId}/health`, { method: 'POST', body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.data.status, 'connected');
    assert.equal(r.data.health, 'configured');

    // search / patch
    r = await req(baseUrl, '/api/accounts?q=主力');
    assert.equal(r.data.length, 1);
    r = await req(baseUrl, `/api/accounts/${accountId}`, { method: 'PATCH', body: { notes: '已更新' } });
    assert.equal(r.data.notes, '已更新');

    // disable DSH agent so queued tasks do not spawn a real runtime in this unit test
    r = await req(baseUrl, '/api/agents/dsh-local', { method: 'PATCH', body: { enabled: false } });
    assert.equal(r.status, 200);

    // submit task -> queued; workspace defaults under tasks root
    r = await req(baseUrl, '/api/tasks', { method: 'POST', body: { prompt: '测试任务', approvalPolicy: 'ask' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const taskId = r.data.id;
    assert.equal(r.data.status, 'queued');
    assert.ok(r.data.workspace.startsWith(path.join(app.config.tasksRoot)));
    assert.ok(r.data.events.some((e) => e.type === 'created'));

    await new Promise((resolve) => setTimeout(resolve, 1200));
    r = await req(baseUrl, `/api/tasks/${taskId}`);
    assert.equal(r.data.status, 'queued');

    r = await req(baseUrl, `/api/tasks/${taskId}/cancel`, { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.status, 'cancelled');

    // workspace outside allowed roots is rejected
    r = await req(baseUrl, '/api/tasks', { method: 'POST', body: { prompt: '越界', workspace: path.join(base, 'outside') } });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /outside the allowed roots/);

    // settings roundtrip
    r = await req(baseUrl, '/api/settings', { method: 'PUT', body: { taskTimeoutMs: 5000 } });
    assert.equal(r.status, 200);
    r = await req(baseUrl, '/api/settings');
    assert.equal(r.data.taskTimeoutMs, 5000);

    // audit records exist and never contain the secret
    r = await req(baseUrl, '/api/audit?limit=100');
    assert.ok(r.data.some((a) => a.action === 'account.create'));
    assert.ok(r.data.some((a) => a.action === 'task.submit'));
    assert.equal(JSON.stringify(r.data).includes(secretValue), false);

    // delete account cascades secrets
    r = await req(baseUrl, `/api/accounts/${accountId}`, { method: 'DELETE' });
    assert.equal(r.status, 200);
    r = await req(baseUrl, `/api/accounts/${accountId}`);
    assert.equal(r.status, 404);
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
