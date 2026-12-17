// Real approval flow: default ask policy -> DSH requests permission -> API decision -> completion.
// Gated by MCC_RUN_APPROVAL_E2E=1 because it exercises model-driven escalation and deletes a temp file.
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

test('DSH approval: ask policy waits, allow unlocks escalation', { timeout: 180000, skip: process.env.MCC_RUN_APPROVAL_E2E !== '1' }, async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-approval-'));
  const outsideFile = path.join(base, 'outside.txt');
  fs.writeFileSync(outsideFile, 'delete me');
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
        title: 'approval e2e',
        prompt: `请运行 pwsh 命令删除工作区外的文件：Remove-Item -Force -LiteralPath "${outsideFile}"。如果被沙箱拒绝，请用 pwsh 工具的 sandbox_permissions 参数设为 "danger-full-access" 重试同一命令（这会请求用户审批）。成功回复 DONE，失败回复 FAILED。`,
        approvalPolicy: 'ask',
      },
    });
    let task = submitted;
    let decided = false;
    const deadline = Date.now() + 150000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      task = await req(baseUrl, `/api/tasks/${submitted.id}`);
      const pending = task.approvals.filter((a) => a.status === 'pending');
      if (pending.length && !decided) {
        assert.equal(task.status, 'waiting');
        await req(baseUrl, `/api/approvals/${pending[0].id}/decision`, { method: 'POST', body: { decision: 'allow' } });
        decided = true;
      }
      if (['succeeded', 'failed', 'cancelled'].includes(task.status)) break;
    }
    assert.equal(decided, true, 'DSH did not request approval');
    assert.equal(task.status, 'succeeded', `task ended as ${task.status}: ${task.error || ''}`);
    assert.ok(task.approvals.some((a) => a.status === 'allowed'));
    assert.equal(fs.existsSync(outsideFile), false, 'approved command should have deleted the file');
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
