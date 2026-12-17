import { app, BrowserWindow, Menu, ipcMain, shell, dialog } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';
import { listAgents, agentHealthCheck } from '../src/agents.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');

let serverApp = null;
let win = null;
let connectWin = null;
let config = null;
let allowedOrigin = '';

function configPath() {
  return path.join(app.getPath('userData'), 'desktop-config.json');
}

function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2), 'utf8');
}

function loadConfig() {
  let cfg = { mode: 'local', remoteUrl: '', remoteToken: '', lanAccess: false, port: 47321, token: null };
  try {
    cfg = { ...cfg, ...JSON.parse(fs.readFileSync(configPath(), 'utf8')) };
  } catch { /* first run */ }
  if (!cfg.token) cfg.token = randomBytes(24).toString('hex');
  if (!Number.isInteger(cfg.port) || cfg.port <= 0) cfg.port = 47321;
  if (!['local', 'remote'].includes(cfg.mode)) cfg.mode = 'local';
  saveConfig(cfg);
  return cfg;
}

function pairingInfo() {
  const port = config.port;
  const urls = [];
  if (config.lanAccess) {
    for (const addrs of Object.values(os.networkInterfaces())) {
      for (const addr of addrs || []) {
        if (addr.family === 'IPv4' && !addr.internal) urls.push(`http://${addr.address}:${port}`);
      }
    }
  }
  return {
    mode: config.mode,
    lanAccess: config.lanAccess,
    port,
    localUrl: `http://127.0.0.1:${port}`,
    urls,
    token: config.token,
  };
}

function normalizeRemoteUrl(raw) {
  let value = String(raw || '').trim();
  if (!value) throw new Error('server URL is required');
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`;
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error('invalid server URL'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('server URL must use http or https');
  return parsed;
}

function remoteLoadUrl() {
  const parsed = normalizeRemoteUrl(config.remoteUrl);
  if (!parsed.searchParams.get('token') && config.remoteToken) {
    parsed.searchParams.set('token', config.remoteToken);
  }
  return parsed.toString();
}

function localLoadUrl() {
  return `http://127.0.0.1:${config.port}/?token=${encodeURIComponent(config.token)}`;
}

async function startServer() {
  const host = config.lanAccess ? '0.0.0.0' : '127.0.0.1';
  const dataDir = path.join(app.getPath('userData'), 'data');
  const workspaceRoot = path.join(app.getPath('userData'), 'workspace');
  let port = config.port;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      const appInstance = await createApp({
        dataDir,
        workspaceRoot,
        host,
        token: config.token,
        dshPath: process.env.MCC_DSH_PATH || undefined,
      });
      try {
        const info = await appInstance.listen(port, host);
        serverApp = appInstance;
        config.port = info.port;
        saveConfig(config);
        for (const agent of listAgents(serverApp.db).filter((a) => a.type === 'dsh' && a.enabled)) {
          agentHealthCheck(serverApp.db, agent.id, serverApp.settings, serverApp.config.workspaceRoot)
            .then((result) => serverApp?.engine.broadcast('agent.status', { agentId: agent.id, status: result.status }))
            .catch(() => {});
        }
        return info;
      } catch (err) {
        await appInstance.close().catch(() => {});
        throw err;
      }
    } catch (err) {
      if (err && err.code === 'EADDRINUSE') {
        port += 1;
        continue;
      }
      throw err;
    }
  }
  throw new Error('no free port found for the local server');
}

async function stopServer() {
  const old = serverApp;
  serverApp = null;
  if (old) await old.close().catch(() => {});
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '重新加载', role: 'reload' },
        { type: 'separator' },
        { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '服务器',
      submenu: [
        { label: '本机模式（在本机运行服务）', click: () => switchToLocal() },
        { label: '连接远程服务器…', click: () => openConnectWindow() },
        { type: 'separator' },
        { label: '显示配对信息', click: () => showPairingDialog() },
      ],
    },
    {
      label: '手机互通',
      submenu: [
        {
          label: '允许手机 / 局域网访问（本机模式）',
          type: 'checkbox',
          checked: !!config.lanAccess,
          click: async (item) => {
            await toggleLan(item.checked);
          },
        },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'toggleDevTools' },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

function showPairingDialog() {
  const info = pairingInfo();
  let detail;
  if (config.mode === 'remote') {
    detail = `当前为远程服务器模式。\n服务器：${config.remoteUrl}\n令牌：${config.remoteToken ? '已配置（不显示）' : '未配置'}`;
  } else if (info.lanAccess) {
    detail = info.urls.length
      ? `手机 App 配对信息：\n\n地址：${info.urls.join('\n      ')}\n令牌：${info.token}\n\n手机需与电脑在同一局域网（Wi-Fi）。`
      : `已开启局域网访问，但未检测到局域网 IPv4 地址。\n\n令牌：${info.token}`;
  } else {
    detail = `当前仅本机访问。请先在「手机互通 → 允许手机/局域网访问」开启。\n\n令牌：${info.token}`;
  }
  dialog.showMessageBox(win, { type: 'info', title: '手机互通', message: 'Multi-Agent Command Center', detail, buttons: ['好的'] });
}

async function toggleLan(enabled) {
  if (config.mode === 'remote') {
    dialog.showMessageBox(win, { type: 'info', title: '手机互通', message: '当前为远程服务器模式', detail: '请切换到本机模式后再开启局域网访问。', buttons: ['好的'] });
    return pairingInfo();
  }
  if (config.lanAccess === !!enabled) return pairingInfo();
  config.lanAccess = !!enabled;
  saveConfig(config);
  await stopServer();
  await startServer();
  if (win) win.loadURL(localLoadUrl());
  Menu.setApplicationMenu(buildMenu());
  return pairingInfo();
}

async function switchToLocal() {
  config.mode = 'local';
  saveConfig(config);
  await stopServer();
  await startServer();
  if (win) win.loadURL(localLoadUrl());
  Menu.setApplicationMenu(buildMenu());
  return pairingInfo();
}

async function switchToRemote(url, token) {
  const parsed = normalizeRemoteUrl(url);
  config.mode = 'remote';
  config.remoteUrl = parsed.toString();
  config.remoteToken = String(token || '').trim();
  saveConfig(config);
  await stopServer();
  if (win) win.loadURL(remoteLoadUrl());
  Menu.setApplicationMenu(buildMenu());
  return { mode: 'remote', url: config.remoteUrl };
}

function openConnectWindow() {
  if (connectWin && !connectWin.isDestroyed()) {
    connectWin.focus();
    return;
  }
  connectWin = new BrowserWindow({
    width: 560,
    height: 430,
    parent: win || undefined,
    modal: !!win,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: '连接服务器',
    backgroundColor: '#0e1117',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  connectWin.setMenu(null);
  connectWin.loadFile(path.join(__dirname, 'connect.html'));
  connectWin.on('closed', () => { connectWin = null; });
}

function createWindow() {
  const iconPath = path.join(APP_ROOT, 'build', 'icon.png');
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0e1117',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  loadMainWindow();
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    try {
      const origin = new URL(url).origin;
      if (origin === allowedOrigin) return;
    } catch { /* fall through */ }
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });
  win.on('closed', () => { win = null; });
}

function loadMainWindow() {
  if (!win) return;
  if (config.mode === 'remote' && config.remoteUrl) {
    const target = remoteLoadUrl();
    allowedOrigin = new URL(target).origin;
    win.loadURL(target);
  } else {
    const target = localLoadUrl();
    allowedOrigin = new URL(target).origin;
    win.loadURL(target);
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  ipcMain.handle('mcc:get-pairing', async () => pairingInfo());
  ipcMain.handle('mcc:get-mode', async () => ({
    mode: config.mode,
    remoteUrl: config.remoteUrl,
    hasRemoteToken: !!config.remoteToken,
  }));
  ipcMain.handle('mcc:set-lan', async (_event, enabled) => toggleLan(enabled));
  ipcMain.handle('mcc:connect-remote', async (_event, payload) => {
    const result = await switchToRemote(payload?.url, payload?.token);
    if (connectWin && !connectWin.isDestroyed()) connectWin.close();
    return result;
  });
  ipcMain.handle('mcc:connect-local', async () => {
    const result = await switchToLocal();
    if (connectWin && !connectWin.isDestroyed()) connectWin.close();
    return result;
  });

  app.whenReady().then(async () => {
    config = loadConfig();
    try {
      if (config.mode !== 'remote' || !config.remoteUrl) {
        await startServer();
      }
    } catch (err) {
      dialog.showErrorBox('启动失败', `本地服务启动失败：${String(err?.message || err)}`);
      app.quit();
      return;
    }
    Menu.setApplicationMenu(buildMenu());
    createWindow();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    try { serverApp?.close(); } catch { /* ignore */ }
  });
}
