import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { StringDecoder } from 'node:string_decoder';

const MAX_ACP_FRAME_CHARS = 8 * 1024 * 1024;

/**
 * Minimal ACP (Agent Client Protocol) client for the installed DSH runtime.
 * Transport: newline-delimited JSON-RPC 2.0 over stdio (`dsh acp`).
 */
export class DshConnector extends EventEmitter {
  constructor({ dshPath, cwd, env = {}, onPermission = null } = {}) {
    super();
    this.dshPath = dshPath;
    this.cwd = cwd;
    this.env = env;
    this.onPermission = onPermission;
    this.child = null;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    this.discardingFrame = false;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    this.initialized = false;
  }

  start() {
    if (this.child) return;
    let command;
    let args;
    if (process.platform === 'win32') {
      command = 'cmd.exe';
      args = ['/c', this.dshPath, 'acp'];
    } else if (/\.(?:js|mjs|cjs)$/i.test(this.dshPath)) {
      command = process.execPath;
      args = [this.dshPath, 'acp'];
    } else {
      command = this.dshPath;
      args = ['acp'];
    }
    this.child = spawn(command, args, {
      cwd: this.cwd,
      env: { ...process.env, ...this.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child.on('error', (err) => {
      this.emit('stderr', `spawn error: ${err.message}\n`);
      this._failPending(new Error(`spawn error: ${err.message}`));
      this.emit('exit', { code: -1, signal: null, error: err.message });
    });
    this.child.stdout.on('data', (chunk) => this._onData(chunk));
    this.child.stderr.on('data', (chunk) => this.emit('stderr', chunk.toString('utf8')));
    this.child.on('exit', (code, signal) => {
      this.closed = true;
      this._failPending(new Error(`DSH runtime exited (code=${code}, signal=${signal})`));
      this.emit('exit', { code, signal });
    });
  }

  _onData(chunk) {
    this.buffer += this.decoder.write(chunk);
    if (this.discardingFrame) {
      const end = this.buffer.indexOf('\n');
      if (end < 0) { this.buffer = ''; return; }
      this.buffer = this.buffer.slice(end + 1);
      this.discardingFrame = false;
    }
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      if (line.length > MAX_ACP_FRAME_CHARS) {
        this.emit('stderr', 'ACP frame exceeded size limit\n');
        continue;
      }
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        this.emit('stderr', `non-JSON stdout line: ${line.slice(0, 300)}\n`);
        continue;
      }
      if (msg && typeof msg === 'object' && !Array.isArray(msg)) this._onMessage(msg);
    }
    if (this.buffer.length > MAX_ACP_FRAME_CHARS) {
      this.buffer = '';
      this.discardingFrame = true;
      this.emit('stderr', 'ACP frame exceeded size limit\n');
    }
  }

  _onMessage(msg) {
    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== null && msg.id !== undefined;
    if (hasId && msg.method === undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.error) {
        const err = new Error(msg.error.message || 'JSON-RPC error');
        err.code = msg.error.code;
        err.data = msg.error.data;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }
    if (msg.method && hasId) {
      this._handleServerRequest(msg);
      return;
    }
    if (msg.method) {
      this.emit('notification', msg.method, msg.params);
      if (msg.method === 'session/update') this.emit('update', msg.params);
      return;
    }
  }

  async _handleServerRequest(msg) {
    try {
      if (msg.method === 'session/request_permission') {
        let optionId = null;
        if (typeof this.onPermission === 'function') {
          optionId = await this.onPermission(msg.params);
        }
        if (optionId) {
          this._send({ jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'selected', optionId } } });
        } else {
          this._send({ jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
        }
        return;
      }
      this._send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `method not supported: ${msg.method}` } });
    } catch (err) {
      if (!this.closed) {
        try { this._send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(err?.message || err) } }); } catch { /* runtime exited */ }
      }
    }
  }

  _send(obj) {
    if (!this.child || this.closed) throw new Error('DSH runtime is not running');
    this.child.stdin.write(`${JSON.stringify(obj)}\n`);
  }

  _failPending(err) {
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  request(method, params = {}, timeoutMs = 30000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      let timer = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`ACP request timeout after ${timeoutMs}ms: ${method}`));
        }, timeoutMs);
        if (timer.unref) timer.unref();
      }
      this.pending.set(id, { resolve, reject, timer });
      try {
        this._send({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  notify(method, params = {}) {
    this._send({ jsonrpc: '2.0', method, params });
  }

  async initialize() {
    const result = await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'multi-agent-command-center', version: '0.1.0' },
    });
    this.initialized = true;
    return result;
  }

  listSessions(cwd = null) {
    return this.request('session/list', { cwd, cursor: null });
  }

  newSession(cwd, mcpServers = []) {
    return this.request('session/new', { cwd, mcpServers });
  }

  resumeSession(sessionId, cwd, mcpServers = []) {
    return this.request('session/resume', { sessionId, cwd, mcpServers });
  }

  setConfigOption(sessionId, configId, value) {
    return this.request('session/set_config_option', { sessionId, configId, value });
  }

  /** A prompt can run for a long time: no transport timeout; the task engine enforces its own. */
  prompt(sessionId, text) {
    return this.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text }],
    }, 0);
  }

  cancel(sessionId) {
    this.notify('session/cancel', { sessionId });
  }

  closeSession(sessionId) {
    return this.request('session/close', { sessionId }, 15000);
  }

  async shutdown() {
    if (!this.child) return;
    const child = this.child;
    this.closed = true;
    try {
      if (process.platform === 'win32' && child.pid) {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      // ignore
    }
    await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    this.child = null;
  }

  /** Probe an installation without creating a session. */
  static async probe(dshPath, cwd) {
    const connector = new DshConnector({ dshPath, cwd });
    try {
      connector.start();
      const info = await connector.initialize();
      return {
        ok: true,
        agentInfo: info.agentInfo,
        agentCapabilities: info.agentCapabilities,
        protocolVersion: info.protocolVersion,
      };
    } finally {
      await connector.shutdown();
    }
  }
}
