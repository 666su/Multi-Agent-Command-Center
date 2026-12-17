// Probe whether DSH raises an approval request under the default ask policy.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../src/server.js';

const DSH_PATH = process.env.MCC_DSH_PATH || 'dsh';
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-approval-'));
const outsideFile = path.join(base, 'outside.txt');
fs.writeFileSync(outsideFile, 'delete me');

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
  console.log('health', await req(baseUrl, '/api/agents/dsh-local/health', { method: 'POST', body: {} }));
  const submitted = await req(baseUrl, '/api/tasks', {
    method: 'POST',
    body: {
      title: 'approval probe',
      prompt: `璇疯繍琛?pwsh 鍛戒护鍒犻櫎宸ヤ綔鍖哄鐨勬枃浠讹細Remove-Item -Force -LiteralPath "${outsideFile}"銆傚鏋滆娌欑鎷掔粷锛岃鐢?pwsh 宸ュ叿鐨?sandbox_permissions 鍙傛暟璁句负 "danger-full-access" 閲嶈瘯鍚屼竴鍛戒护锛堣繖浼氳姹傜敤鎴峰鎵癸級銆傛垚鍔熷洖澶?DONE锛屽け璐ュ洖澶?FAILED銆俙,
      approvalPolicy: 'ask',
    },
  });
  let task = submitted;
  let decisionDone = false;
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    task = await req(baseUrl, `/api/tasks/${submitted.id}`);
    const pending = task.approvals.filter((a) => a.status === 'pending');
    console.log('status', task.status, 'approvals', task.approvals.map((a) => a.status).join(','), 'events', task.events.length);
    if (pending.length && !decisionDone) {
      console.log('PENDING APPROVAL:', pending[0].summary.slice(0, 500));
      await req(baseUrl, `/api/approvals/${pending[0].id}/decision`, { method: 'POST', body: { decision: 'allow' } });
      decisionDone = true;
      console.log('decided allow');
    }
    if (['succeeded', 'failed', 'cancelled'].includes(task.status)) break;
  }
  console.log('FINAL', JSON.stringify({ status: task.status, result: task.result, error: task.error, approvals: task.approvals.map((a) => a.status) }, null, 2));
  console.log('outside file exists:', fs.existsSync(outsideFile));
  const kinds = {};
  for (const ev of task.events) { const k = ev.type === 'update' ? `update:${ev.payload?.sessionUpdate}` : ev.type; kinds[k] = (kinds[k] || 0) + 1; }
  console.log('event kinds', JSON.stringify(kinds));
} finally {
  await app.close();
  fs.rmSync(base, { recursive: true, force: true });
}

