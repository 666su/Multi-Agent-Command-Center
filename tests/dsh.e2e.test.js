// Real end-to-end acceptance: control plane -> local DSH (ACP) -> real file + test run -> events/artifacts.
// Run with: node --test tests/dsh.e2e.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';

const DSH_PATH = process.env.MCC_DSH_PATH || 'dsh';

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
  if (!res.ok) throw new Error(`${res.status}: ${JSON.stringify(data)}`);
  return data;
}

test('DSH real execution: create Python file, run unittest, return artifacts', { timeout: 300000 }, async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-dsh-'));
  const app = await createApp({
    dataDir: path.join(base, 'data'),
    workspaceRoot: path.join(base, 'workspace'),
    dshPath: DSH_PATH,
  });
  const { port } = await app.listen(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const health = await req(baseUrl, '/api/agents/dsh-local/health', { method: 'POST', body: {} });
    assert.equal(health.ok, true, `DSH probe failed: ${health.error || ''}`);

    const prompt = [
      '请完成以下工作，全部在当前工作目录内进行：',
      '1) 创建 test_app.py：定义 add(a, b) 返回两数之和，并写一个 unittest 测试类验证 add(2,3)==5；',
      '2) 运行 python -m unittest -v 执行测试；',
      '3) 把测试命令与结果摘要写入 test_report.txt；',
      '完成后只回复 DONE。',
    ].join('\n');

    const submitted = await req(baseUrl, '/api/tasks', {
      method: 'POST',
      body: { title: 'Python 文件 + unittest 验收', prompt, approvalPolicy: 'auto' },
    });
    assert.equal(submitted.status, 'queued');

    const deadline = Date.now() + 280000;
    let task = submitted;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      task = await req(baseUrl, `/api/tasks/${submitted.id}`);
      if (['succeeded', 'failed', 'cancelled'].includes(task.status)) break;
    }
    console.log('\n--- task summary ---');
    console.log(JSON.stringify({ status: task.status, error: task.error, result: task.result, session: task.session_id }, null, 2));
    console.log('--- event kinds ---');
    const kinds = {};
    for (const ev of task.events) {
      const key = ev.type === 'update' ? `update:${ev.payload?.sessionUpdate}` : ev.type;
      kinds[key] = (kinds[key] || 0) + 1;
    }
    console.log(JSON.stringify(kinds, null, 2));
    console.log('--- tool calls ---');
    for (const ev of task.events) {
      if (ev.type === 'update' && ev.payload?.sessionUpdate === 'tool_call') {
        console.log(ev.payload.title, JSON.stringify(ev.payload.rawInput).slice(0, 300));
      }
    }
    console.log('--- artifacts ---');
    console.log(task.artifacts.map((a) => `${a.rel_path} (${a.kind}, ${a.size}B)`).join('\n'));

    assert.equal(task.status, 'succeeded', `task ended as ${task.status}: ${task.error || ''}`);
    assert.ok(task.events.some((e) => e.type === 'update' && e.payload?.sessionUpdate === 'agent_message_chunk'), 'assistant text streamed');
    assert.ok(task.events.some((e) => e.type === 'update' && e.payload?.sessionUpdate === 'tool_call'), 'tool calls recorded');
    const rels = task.artifacts.map((a) => a.rel_path);
    assert.ok(rels.includes('test_app.py'), `test_app.py missing from artifacts: ${rels.join(', ')}`);
    assert.ok(rels.includes('test_report.txt'), `test_report.txt missing from artifacts: ${rels.join(', ')}`);
    const appFile = fs.readFileSync(path.join(task.workspace, 'test_app.py'), 'utf8');
    assert.match(appFile, /def add/);
    assert.match(appFile, /unittest/);
    const report = fs.readFileSync(path.join(task.workspace, 'test_report.txt'), 'utf8');
    assert.match(report, /OK|passed|ran 1 test/i);
    console.log('--- test_app.py ---\n' + appFile.slice(0, 1500));
    console.log('--- test_report.txt ---\n' + report.slice(0, 1500));
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
