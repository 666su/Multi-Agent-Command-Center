import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { openDb, seedDefaults, getSetting, setSetting, DEFAULT_DSH_PATH } from './db.js';
import { setVaultKeyFile } from './vault.js';
import { TaskEngine } from './task-engine.js';
import { PLATFORMS } from './platforms.js';
import {
  listAccounts, getAccount, createAccount, updateAccount, deleteAccount,
  setSecret, deleteSecret, listSecretNames, accountHealthCheck,
} from './accounts.js';
import {
  listAgents, getAgent, createAgent, updateAgent, deleteAgent, agentHealthCheck, resolveDshPath,
} from './agents.js';
import { listArtifacts, openArtifactDownload } from './artifacts.js';
import { openBrowserProfile, PLATFORM_URLS, assertProfileIsolation } from './browser.js';
import { listAudit, writeAudit } from './audit.js';
import { redactDeep } from './redact.js';
import { now, ensureDir } from './util.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function isLoopback(host) {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

async function readBody(req, limit = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('request body too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch { throw new Error('invalid JSON body'); }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

export async function createApp(options = {}) {
  const dataDir = path.resolve(options.dataDir || process.env.MCC_DATA_DIR || path.join(PROJECT_ROOT, 'data'));
  const workspaceRoot = path.resolve(options.workspaceRoot || process.env.MCC_WORKSPACE || path.join(PROJECT_ROOT, 'workspace'));
  const tasksRoot = path.join(workspaceRoot, 'tasks');
  ensureDir(dataDir);
  ensureDir(tasksRoot);
  setVaultKeyFile(path.join(dataDir, 'vault.key'));
  const db = openDb(path.join(dataDir, 'command-center.db'));
  const host = options.host || process.env.MCC_HOST || '127.0.0.1';
  let token = options.token || process.env.MCC_TOKEN || null;
  if (!isLoopback(host) && !token) token = randomBytes(24).toString('hex');

  const config = {
    projectRoot: PROJECT_ROOT,
    dataDir,
    workspaceRoot,
    tasksRoot,
    dbPath: path.join(dataDir, 'command-center.db'),
    dshPath: options.dshPath || process.env.MCC_DSH_PATH || DEFAULT_DSH_PATH,
    host,
    token,
    lanAccess: !isLoopback(host),
  };
  seedDefaults(db, config);
  const settings = {
    get: (key, fallback) => getSetting(db, key, fallback),
    set: (key, value) => setSetting(db, key, value),
  };

  const sseClients = new Set();
  const broadcast = (event, data) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(redactDeep(data))}\n\n`;
    for (const res of sseClients) {
      try { res.write(payload); } catch { /* ignore */ }
    }
  };
  const heartbeat = setInterval(() => {
    for (const res of sseClients) {
      try { res.write(': heartbeat\n\n'); } catch { /* ignore */ }
    }
  }, 15000);
  heartbeat.unref?.();

  const engine = new TaskEngine({ db, config, broadcast, settings });
  engine.start();

  const api = {
    // ---- health / meta ----
    'GET /api/health': async () => ({
      ok: true, name: 'multi-agent-command-center', version: '0.1.0', time: now(),
      host, port: server.address()?.port, loopback: isLoopback(host),
    }),
    'GET /api/stats': async () => engine.stats(),
    'GET /api/pairing': async () => {
      const port = server.address()?.port || null;
      const urls = [];
      if (config.lanAccess) {
        for (const addrs of Object.values(os.networkInterfaces())) {
          for (const addr of addrs || []) {
            if (addr.family === 'IPv4' && !addr.internal) urls.push(`http://${addr.address}:${port}`);
          }
        }
      }
      return {
        lanAccess: config.lanAccess,
        port,
        localUrl: `http://127.0.0.1:${port}`,
        urls,
        token: token || null,
      };
    },
    'GET /api/platforms': async () => PLATFORMS,
    'GET /api/settings': async () => ({
      allowedRoots: getSetting(db, 'allowedRoots', [workspaceRoot]),
      dshPath: getSetting(db, 'dsh.path', config.dshPath),
      dshProvider: getSetting(db, 'dsh.provider', 'deepseek-account'),
      dshModel: getSetting(db, 'dsh.model', 'deepseek-flash'),
      taskTimeoutMs: getSetting(db, 'taskTimeoutMs', 30 * 60 * 1000),
    }),
    'PUT /api/settings': async (ctx) => {
      const body = ctx.body;
      if (body.allowedRoots !== undefined) {
        if (!Array.isArray(body.allowedRoots)) throw new Error('allowedRoots must be an array');
        setSetting(db, 'allowedRoots', body.allowedRoots.map(String).filter(Boolean));
      }
      if (body.dshPath !== undefined) setSetting(db, 'dsh.path', String(body.dshPath));
      if (body.dshProvider !== undefined) setSetting(db, 'dsh.provider', String(body.dshProvider));
      if (body.dshModel !== undefined) setSetting(db, 'dsh.model', String(body.dshModel));
      if (body.taskTimeoutMs !== undefined) {
        const ms = Number(body.taskTimeoutMs);
        if (!Number.isFinite(ms) || ms < 1000) throw new Error('taskTimeoutMs must be >= 1000');
        setSetting(db, 'taskTimeoutMs', Math.floor(ms));
      }
      const dshAgents = listAgents(db).filter((a) => a.type === 'dsh');
      for (const agent of dshAgents) {
        updateAgent(db, agent.id, {
          config: {
            dshPath: getSetting(db, 'dsh.path'),
            provider: getSetting(db, 'dsh.provider'),
            model: getSetting(db, 'dsh.model'),
            timeoutMs: getSetting(db, 'taskTimeoutMs'),
          },
        });
      }
      writeAudit(db, { action: 'settings.update', detail: Object.keys(body) });
      return { ok: true };
    },

    // ---- accounts ----
    'GET /api/accounts': async (ctx) => listAccounts(db, ctx.query),
    'POST /api/accounts': async (ctx) => {
      if (ctx.body.profileDir) assertProfileIsolation(db, dataDir, null, String(ctx.body.profileDir));
      const account = createAccount(db, ctx.body);
      writeAudit(db, { action: 'account.create', target: account.id, detail: { platform: account.platform, name: account.name } });
      return account;
    },
    'GET /api/accounts/:id': async (ctx) => {
      const account = getAccount(db, ctx.params.id);
      if (!account) throw new Error('account not found');
      return account;
    },
    'PATCH /api/accounts/:id': async (ctx) => {
      if (ctx.body.profileDir !== undefined) assertProfileIsolation(db, dataDir, ctx.params.id, ctx.body.profileDir ? String(ctx.body.profileDir) : null);
      const account = updateAccount(db, ctx.params.id, ctx.body);
      writeAudit(db, { action: 'account.update', target: ctx.params.id, detail: Object.keys(ctx.body) });
      return account;
    },
    'DELETE /api/accounts/:id': async (ctx) => {
      deleteAccount(db, ctx.params.id);
      writeAudit(db, { action: 'account.delete', target: ctx.params.id });
      return { ok: true };
    },
    'POST /api/accounts/:id/enable': async (ctx) => {
      const enabled = ctx.body.enabled !== false;
      const account = updateAccount(db, ctx.params.id, { enabled, status: enabled ? 'disconnected' : 'disabled' });
      writeAudit(db, { action: enabled ? 'account.enable' : 'account.disable', target: ctx.params.id });
      return account;
    },
    'POST /api/accounts/:id/health': async (ctx) => {
      const result = accountHealthCheck(db, ctx.params.id);
      writeAudit(db, { action: 'account.health', target: ctx.params.id, detail: result });
      return result;
    },
    'POST /api/accounts/:id/open': async (ctx) => {
      const account = getAccount(db, ctx.params.id);
      if (!account) throw new Error('account not found');
      if (account.enabled === false) throw new Error('account is disabled');
      const profileDir = assertProfileIsolation(db, dataDir, account.id, account.profile_dir);
      const url = ctx.body.url || PLATFORM_URLS[account.platform] || null;
      const result = openBrowserProfile({ profileDir, url });
      if (!account.profile_dir) updateAccount(db, account.id, { profileDir });
      writeAudit(db, { action: 'account.open', target: account.id, detail: { url: result.url, profileDir: result.profileDir } });
      return result;
    },
    'GET /api/accounts/:id/secrets': async (ctx) => listSecretNames(db, ctx.params.id),
    'POST /api/accounts/:id/secrets': async (ctx) => {
      const names = setSecret(db, ctx.params.id, ctx.body.name, ctx.body.value);
      writeAudit(db, { action: 'secret.set', target: ctx.params.id, detail: { name: ctx.body.name } });
      return names;
    },
    'DELETE /api/accounts/:id/secrets/:name': async (ctx) => {
      const names = deleteSecret(db, ctx.params.id, ctx.params.name);
      writeAudit(db, { action: 'secret.delete', target: ctx.params.id, detail: { name: ctx.params.name } });
      return names;
    },

    // ---- agents ----
    'GET /api/agents': async () => listAgents(db),
    'POST /api/agents': async (ctx) => {
      const agent = createAgent(db, ctx.body);
      writeAudit(db, { action: 'agent.create', target: agent.id, detail: { type: agent.type } });
      return agent;
    },
    'GET /api/agents/:id': async (ctx) => {
      const agent = getAgent(db, ctx.params.id);
      if (!agent) throw new Error('agent not found');
      return agent;
    },
    'PATCH /api/agents/:id': async (ctx) => {
      const agent = updateAgent(db, ctx.params.id, ctx.body);
      writeAudit(db, { action: 'agent.update', target: ctx.params.id, detail: Object.keys(ctx.body) });
      return agent;
    },
    'DELETE /api/agents/:id': async (ctx) => {
      deleteAgent(db, ctx.params.id);
      writeAudit(db, { action: 'agent.delete', target: ctx.params.id });
      return { ok: true };
    },
    'POST /api/agents/:id/health': async (ctx) => {
      const result = await agentHealthCheck(db, ctx.params.id, settings, workspaceRoot);
      writeAudit(db, { action: 'agent.health', target: ctx.params.id, detail: { ok: result.ok, status: result.status } });
      broadcast('agent.status', { agentId: ctx.params.id, status: result.status });
      return result;
    },

    // ---- tasks ----
    'GET /api/tasks': async (ctx) => engine.listTasks(ctx.query),
    'POST /api/tasks': async (ctx) => {
      const task = engine.submit(ctx.body);
      return task;
    },
    'GET /api/tasks/:id': async (ctx) => {
      const task = engine.getTaskDetail(ctx.params.id);
      if (!task) throw new Error('task not found');
      return task;
    },
    'POST /api/tasks/:id/cancel': async (ctx) => engine.cancelTask(ctx.params.id),
    'POST /api/tasks/:id/retry': async (ctx) => engine.retryTask(ctx.params.id),
    'GET /api/tasks/:id/events': async (ctx) => {
      const task = engine.getTaskDetail(ctx.params.id);
      if (!task) throw new Error('task not found');
      return task.events;
    },

    // ---- approvals ----
    'GET /api/approvals': async (ctx) => engine.listApprovals(ctx.query.status || null),
    'POST /api/approvals/:id/decision': async (ctx) => {
      const decision = ctx.body.decision;
      if (!['allow', 'reject'].includes(decision)) throw new Error('decision must be allow or reject');
      return engine.decideApproval(ctx.params.id, decision);
    },

    // ---- artifacts ----
    'GET /api/artifacts': async (ctx) => listArtifacts(db, ctx.query.taskId || null),
    'GET /api/artifacts/:id/download': async (ctx) => {
      const { artifact, absPath, fd, size } = openArtifactDownload(db, ctx.params.id);
      return { __file: absPath, fd, size, filename: artifact.rel_path.split('/').pop() || 'artifact' };
    },

    // ---- dsh sessions / audit / workflows ----
    'GET /api/sessions': async (ctx) => engine.listDshSessions(ctx.query.cwd || null),
    'GET /api/audit': async (ctx) => listAudit(db, ctx.query.limit || 200),
    'GET /api/workflows': async () => db.prepare('SELECT * FROM workflows ORDER BY created_at').all(),
  };

  function matchRoute(method, pathname) {
    for (const [key, handler] of Object.entries(api)) {
      const [routeMethod, routePath] = key.split(' ');
      if (routeMethod !== method) continue;
      const routeParts = routePath.split('/');
      const pathParts = pathname.split('/');
      if (routeParts.length !== pathParts.length) continue;
      const params = {};
      let matched = true;
      for (let i = 0; i < routeParts.length; i += 1) {
        const r = routeParts[i];
        if (r.startsWith(':')) params[r.slice(1)] = decodeURIComponent(pathParts[i]);
        else if (r !== pathParts[i]) { matched = false; break; }
      }
      if (matched) return { handler, params };
    }
    return null;
  }

  function cookieToken(req) {
    const cookie = req.headers.cookie || '';
    for (const part of cookie.split(';')) {
      const idx = part.indexOf('=');
      if (idx < 0) continue;
      if (part.slice(0, idx).trim() === 'mcc_token') return decodeURIComponent(part.slice(idx + 1).trim());
    }
    return '';
  }

  function authorized(req, url) {
    if (!token) return true;
    const header = req.headers.authorization || '';
    const presented = header.startsWith('Bearer ')
      ? header.slice(7).trim()
      : (url.searchParams.get('token') || cookieToken(req));
    return presented === token;
  }

  function serveStatic(req, res, pathname) {
    let rel = pathname === '/' ? '/index.html' : pathname;
    rel = decodeURIComponent(rel);
    const filePath = path.resolve(path.join(PROJECT_ROOT, 'public'), `.${rel}`);
    const publicRoot = path.resolve(path.join(PROJECT_ROOT, 'public'));
    if (!filePath.startsWith(publicRoot + path.sep) && filePath !== publicRoot) {
      res.writeHead(403); res.end('forbidden'); return;
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404); res.end('not found'); return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'no-store',
    });
    fs.createReadStream(filePath).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname;
    const method = req.method || 'GET';
    if (token && url.searchParams.get('token') === token) {
      // A page opened with ?token= keeps a same-origin HttpOnly cookie so SSE and
      // artifact downloads (which cannot set Authorization headers) keep working.
      res.setHeader('Set-Cookie', `mcc_token=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`);
    }
    try {
      if (pathname === '/api/events' && method === 'GET') {
        if (!authorized(req, url)) return sendJson(res, 401, { error: 'unauthorized' });
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.write(`event: hello\ndata: ${JSON.stringify({ time: now() })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }
      if (pathname.startsWith('/api/')) {
        if (!authorized(req, url)) return sendJson(res, 401, { error: 'unauthorized' });
        const route = matchRoute(method, pathname);
        if (!route) return sendJson(res, 404, { error: 'not found' });
        const body = ['POST', 'PUT', 'PATCH'].includes(method) ? await readBody(req) : {};
        const query = Object.fromEntries(url.searchParams.entries());
        const result = await route.handler({ params: route.params, query, body, req });
        if (result && result.__file) {
          const filePath = result.__file;
          let stream;
          try {
            stream = fs.createReadStream(filePath, { fd: result.fd, autoClose: true });
            res.writeHead(200, {
              'Content-Type': 'application/octet-stream',
              'Content-Length': result.size,
              'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'no-store',
            });
            stream.on('error', () => res.destroy());
            res.on('close', () => stream.destroy());
            stream.pipe(res);
          } catch (err) {
            if (stream) stream.destroy();
            else fs.closeSync(result.fd);
            throw err;
          }
          return;
        }
        return sendJson(res, 200, result ?? { ok: true });
      }
      if (method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
      return serveStatic(req, res, pathname);
    } catch (err) {
      const status = /not found/i.test(String(err?.message)) ? 404 : 400;
      return sendJson(res, status, { error: String(err?.message || err) });
    }
  });

  const app = {
    server, db, engine, config, settings, api,
    listen: (port, hostArg) => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port ?? 0, hostArg ?? host, () => resolve({ port: server.address().port, host: hostArg ?? host }));
    }),
    close: async () => {
      clearInterval(heartbeat);
      for (const res of sseClients) { try { res.end(); } catch { /* ignore */ } }
      sseClients.clear();
      await engine.shutdown();
      await new Promise((resolve) => server.close(() => resolve()));
      try { db.close(); } catch { /* ignore */ }
    },
  };
  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const app = await createApp({});
  const port = Number(process.env.MCC_PORT || 47321);
  const host = app.config.host;
  const info = await app.listen(port, host);
  const url = `http://${info.host === '0.0.0.0' || info.host === '::' ? '127.0.0.1' : info.host}:${info.port}`;
  console.log('Multi-Agent Command Center');
  console.log(`  URL:  ${url}`);
  if (app.config.token) console.log('  Token: (configured; see /etc/mcc/mcc.env)');
  if (!isLoopback(host)) {
    console.warn('  WARNING: listening on a non-loopback address. Keep it behind a private network/tunnel and use the token.');
  }
  console.log(`  Data: ${app.config.dataDir}`);
  console.log(`  Workspaces: ${app.config.workspaceRoot}`);
  // Probe the local DSH runtime in the background (does not block startup).
  const dshAgents = listAgents(app.db).filter((a) => a.type === 'dsh' && a.enabled);
  for (const agent of dshAgents) {
    agentHealthCheck(app.db, agent.id, app.settings, app.config.workspaceRoot).then((r) => {
      console.log(`  DSH agent ${agent.name}: ${r.ok ? 'idle' : `error (${r.error})`}`);
      app.engine.broadcast('agent.status', { agentId: agent.id, status: r.status });
    }).catch(() => {});
  }
  const shutdown = async () => {
    console.log('\nShutting down…');
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

export { PROJECT_ROOT, isLoopback };
