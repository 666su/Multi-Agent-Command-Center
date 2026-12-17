// Probe the installed DSH ACP server: initialize handshake only.
const { spawn } = require('node:child_process');
const DSH = process.env.MCC_DSH_PATH || 'dsh';

const child = spawn('cmd.exe', ['/c', DSH, 'acp'], { stdio: ['pipe', 'pipe', 'pipe'] });
let buf = '';
const stderr = [];
child.stderr.on('data', (d) => stderr.push(d.toString()));
child.on('error', (e) => { console.error('SPAWN ERROR', e); process.exit(1); });

function send(obj) { child.stdin.write(JSON.stringify(obj) + '\n'); }

let phase = 0;
child.stdout.on('data', (d) => {
  buf += d.toString();
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { console.log('NONJSON:', line.slice(0, 300)); continue; }
    console.log('<<', JSON.stringify(msg).slice(0, 1500));
    if (msg.id === 1 && phase === 0) {
      phase = 1;
      send({ jsonrpc: '2.0', id: 2, method: 'session/list', params: { cwd: null, cursor: null } });
    } else if (msg.id === 2) {
      console.log('--- stderr tail ---');
      console.log(stderr.join('').slice(-800));
      child.kill();
      process.exit(0);
    }
  }
});

send({
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'probe', version: '0.0.1' } },
});
setTimeout(() => { console.log('TIMEOUT stderr:', stderr.join('').slice(-1500)); child.kill(); process.exit(2); }, 45000);
