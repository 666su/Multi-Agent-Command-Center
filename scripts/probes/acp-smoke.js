// End-to-end smoke test of the installed DSH ACP server (Phase 2 acceptance).
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const DSH = process.env.MCC_DSH_PATH || 'dsh';
const cwd = path.resolve(__dirname, '..', '..', 'workspace', 'dsh-smoke');
fs.mkdirSync(cwd, { recursive: true });
const target = path.join(cwd, 'hello.txt');
try { fs.unlinkSync(target); } catch {}

const child = spawn('cmd.exe', ['/c', DSH, 'acp'], { stdio: ['pipe', 'pipe', 'pipe'], cwd });
const stderr = [];
child.stderr.on('data', (d) => stderr.push(d.toString()));
let buf = '';
let sessionId = null;
const updates = [];

function send(obj) { child.stdin.write(JSON.stringify(obj) + '\n'); }

function handle(msg) {
  if (msg.method === 'session/update') {
    const u = msg.params.update;
    updates.push(u);
    const t = u.sessionUpdate;
    if (t === 'agent_message_chunk' || t === 'agent_thought_chunk') {
      process.stdout.write(t === 'agent_message_chunk' ? u.content.text : '');
    } else {
      console.log(`[update ${t}]`, JSON.stringify(u).slice(0, 400));
    }
    return;
  }
  if (msg.method === 'session/request_permission') {
    console.log('[permission]', JSON.stringify(msg.params).slice(0, 500));
    const allow = (msg.params.options || []).find((o) => o.kind === 'allow_once') || (msg.params.options || [])[0];
    send({ jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'selected', optionId: allow.optionId } } });
    return;
  }
  if (msg.id === 1) {
    console.log('[initialize]', JSON.stringify(msg.result.agentCapabilities));
    send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
  } else if (msg.id === 2) {
    if (msg.error) { console.log('session/new ERROR', JSON.stringify(msg.error)); finish(1); return; }
    sessionId = msg.result.sessionId;
    console.log('\n[session]', sessionId);
    console.log('[configOptions]', JSON.stringify(msg.result.configOptions).slice(0, 1600));
    send({ jsonrpc: '2.0', id: 21, method: 'session/set_config_option', params: {
      sessionId, configId: 'model', value: '["deepseek-account","deepseek-flash"]',
    } });
  } else if (msg.id === 21) {
    console.log('[set model]', JSON.stringify(msg.result || msg.error).slice(0, 400));
    send({ jsonrpc: '2.0', id: 3, method: 'session/prompt', params: {
      sessionId,
      prompt: [{ type: 'text', text: '璇风敤 write 宸ュ叿鍦ㄥ綋鍓嶇洰褰曞垱寤烘枃浠?hello.txt锛屽唴瀹逛负 "hello from DSH via ACP"銆傚畬鎴愬悗鍙洖澶?DONE銆? }],
    } });
  } else if (msg.id === 3) {
    console.log('\n[prompt result]', JSON.stringify(msg.result || msg.error));
    const exists = fs.existsSync(target);
    console.log('[hello.txt exists]', exists, exists ? JSON.stringify(fs.readFileSync(target, 'utf8')) : '');
    console.log('[update kinds]', [...new Set(updates.map((u) => u.sessionUpdate))].join(', '));
    send({ jsonrpc: '2.0', id: 4, method: 'session/close', params: { sessionId } });
  } else if (msg.id === 4) {
    console.log('[closed]', JSON.stringify(msg.result || msg.error));
    finish(0);
  }
}

child.stdout.on('data', (d) => {
  buf += d.toString();
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { console.log('NONJSON:', line.slice(0, 200)); continue; }
    try { handle(msg); } catch (e) { console.log('HANDLE ERROR', e); }
  }
});

function finish(code) {
  console.log('\n--- stderr tail ---');
  console.log(stderr.join('').slice(-1200));
  try { child.kill(); } catch {}
  setTimeout(() => process.exit(code), 500);
}

send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
  protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'command-center-smoke', version: '0.1.0' },
} });
setTimeout(() => { console.log('TIMEOUT stderr:', stderr.join('').slice(-1500)); finish(2); }, 240000);

