// Probe cancellation: submit a long-running task, cancel it, expect cancelled quickly.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../src/server.js';

const DSH_PATH = process.env.MCC_DSH_PATH || 'dsh';
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-cancel-'));
async function req(baseUrl, pathname, { method = 'GET', body } = {}) {
  const init = { method, headers: {} };
  if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await fetch(`${baseUrl}${pathname}`, init);
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) throw new Error(`${res.status}: ${JSON.stringify(data)}`);
  return data;
}
const app = await createApp({ dataDir: path.join(base, 'data'), workspaceRoot: path.join(base, 'workspace'), dshPath: DSH_PATH });
const { port } = await app.listen(0, '127.0.0.1');
const baseUrl = `http://127.0.0.1:${port}`;
try {
  await req(baseUrl, '/api/agents/dsh-local/health', { method: 'POST', body: {} });
  const submitted = await req(baseUrl, '/api/tasks', {
    method: 'POST',
    body: { title: 'cancel probe', prompt: '璇疯繍琛?pwsh 鍛戒护锛歋tart-Sleep -Seconds 120锛涘畬鎴愬悗鍥炲 DONE銆?, approvalPolicy: 'auto' },
  });
  let task = submitted;
  let cancelled = false;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    task = await req(baseUrl, `/api/tasks/${submitted.id}`);
    console.log('status', task.status, 'events', task.events.length);
    if (task.status === 'running' && task.session_id && task.events.some((e) => e.type === 'update') && !cancelled) {
      console.log('cancelling鈥?);
      await req(baseUrl, `/api/tasks/${submitted.id}/cancel`, { method: 'POST', body: {} });
      cancelled = true;
    }
    if (['succeeded', 'failed', 'cancelled'].includes(task.status)) break;
  }
  console.log('FINAL', JSON.stringify({ status: task.status, result: task.result, error: task.error }, null, 2));
} finally {
  await app.close();
  fs.rmSync(base, { recursive: true, force: true });
}

