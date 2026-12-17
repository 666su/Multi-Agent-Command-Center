// Real cancellation: start a long-running task, cancel after the session is live.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';

const DSH_PATH = process.env.MCC_DSH_PATH || 'dsh';

async function req(baseUrl, pathname, { method = 'GET', body } = {}) {
  const init = { method, headers: {} };
  if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await fetch(`${baseUrl}${pathname}`, init);
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) throw new Error(`${res.status}: ${JSON.stringify(data)}`);
  return data;
}

test('DSH cancel: session/cancel stops a running task', { timeout: 120000, skip: process.env.MCC_RUN_CANCEL_E2E !== '1' }, async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-cancel-'));
  const app = await createApp({
    dataDir: path.join(base, 'data'),
    workspaceRoot: path.join(base, 'workspace'),
    dshPath: DSH_PATH,
  });
  const { port } = await app.listen(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await req(baseUrl, '/api/agents/dsh-local/health', { method: 'POST', body: {} });
    const submitted = await req(baseUrl, '/api/tasks', {
      method: 'POST',
      body: {
        title: 'cancel e2e',
        prompt: '请运行 pwsh 命令：Start-Sleep -Seconds 120；完成后回复 DONE。',
        approvalPolicy: 'auto',
      },
    });
    let task = submitted;
    let cancelRequested = false;
    const deadline = Date.now() + 100000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      task = await req(baseUrl, `/api/tasks/${submitted.id}`);
      if (!cancelRequested && task.status === 'running' && task.session_id
        && task.events.some((e) => e.type === 'update')) {
        await req(baseUrl, `/api/tasks/${submitted.id}/cancel`, { method: 'POST', body: {} });
        cancelRequested = true;
      }
      if (['succeeded', 'failed', 'cancelled'].includes(task.status)) break;
    }
    assert.equal(cancelRequested, true, 'task never became cancellable');
    assert.equal(task.status, 'cancelled', `task ended as ${task.status}: ${task.error || ''}`);
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
