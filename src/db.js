import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { now, uid, parseJson, toJson } from './util.js';

export const DEFAULT_DSH_PATH = process.env.MCC_DSH_PATH || 'dsh';
export const DEFAULT_PROVIDER = process.platform === 'win32' ? 'deepseek-account' : 'deepseek-official';
export const DEFAULT_MODEL = process.platform === 'win32' ? 'deepseek-flash' : 'deepseek-v4-flash';
export const DSH_CAPABILITIES = [
  'Chat / Reasoning', 'Vision', 'File', 'Code', 'Terminal', 'Browser',
  'Computer Use', 'Workflow', 'Agent Control', 'Streaming',
];

const SCHEMA = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  auth_method TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unknown',
  enabled INTEGER NOT NULL DEFAULT 1,
  groups TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  capabilities TEXT NOT NULL DEFAULT '[]',
  proxy_url TEXT,
  timezone TEXT,
  profile_dir TEXT,
  credential_ref TEXT,
  adapter TEXT,
  health TEXT NOT NULL DEFAULT 'unknown',
  last_used_at INTEGER,
  last_health_at INTEGER,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS secrets (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  platform TEXT,
  connection TEXT NOT NULL,
  node TEXT NOT NULL DEFAULT 'local',
  capabilities TEXT NOT NULL DEFAULT '[]',
  workdirs TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'offline',
  concurrency INTEGER NOT NULL DEFAULT 1,
  permissions TEXT NOT NULL DEFAULT '{}',
  last_heartbeat INTEGER,
  current_task TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  config TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL,
  agent_id TEXT,
  account_id TEXT,
  workspace TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  reasoning_effort TEXT,
  approval_policy TEXT NOT NULL DEFAULT 'ask',
  priority INTEGER NOT NULL DEFAULT 0,
  parent_id TEXT,
  dependencies TEXT NOT NULL DEFAULT '[]',
  permissions TEXT NOT NULL DEFAULT '{}',
  session_id TEXT,
  result TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER
);
CREATE TABLE IF NOT EXISTS task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_events_task ON task_events(task_id, seq);
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  kind TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  options TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decision TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL DEFAULT 'local',
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  ip TEXT
);
CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  definition TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`;

export function openDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  return db;
}

export function getSetting(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return fallback;
  return parseJson(row.value, row.value);
}

export function setSetting(db, key, value) {
  db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, toJson(value));
}

export function seedDefaults(db, config) {
  const provider = config.defaultProvider || process.env.MCC_DEFAULT_PROVIDER || DEFAULT_PROVIDER;
  const model = config.defaultModel || process.env.MCC_DEFAULT_MODEL || DEFAULT_MODEL;
  if (getSetting(db, 'dsh.provider') === null) setSetting(db, 'dsh.provider', provider);
  if (getSetting(db, 'dsh.model') === null) setSetting(db, 'dsh.model', model);
  if (getSetting(db, 'dsh.path') === null) setSetting(db, 'dsh.path', config.dshPath || DEFAULT_DSH_PATH);
  if (getSetting(db, 'taskTimeoutMs') === null) setSetting(db, 'taskTimeoutMs', 30 * 60 * 1000);
  if (getSetting(db, 'allowedRoots') === null) setSetting(db, 'allowedRoots', [config.workspaceRoot]);

  const agentCount = db.prepare('SELECT COUNT(*) AS n FROM agents').get().n;
  if (agentCount === 0) {
    const t = now();
    db.prepare(`INSERT INTO agents(id, name, type, platform, connection, node, capabilities, workdirs, status,
        concurrency, permissions, last_heartbeat, current_task, enabled, config, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'dsh-local', 'DSH 本地执行器', 'dsh', 'dsh', 'acp-stdio', 'local',
      toJson(DSH_CAPABILITIES), toJson([config.workspaceRoot]), 'offline', 1,
      toJson({ workspaceOnly: true, approval: 'per-task' }), null, null, 1,
      toJson({
        dshPath: config.dshPath || DEFAULT_DSH_PATH,
        provider: getSetting(db, 'dsh.provider'),
        model: getSetting(db, 'dsh.model'),
        timeoutMs: getSetting(db, 'taskTimeoutMs'),
      }),
      t, t,
    );
  }
}

export function dbHelpers(db) {
  return {
    db,
    get: (sql, ...params) => db.prepare(sql).get(...params),
    all: (sql, ...params) => db.prepare(sql).all(...params),
    run: (sql, ...params) => db.prepare(sql).run(...params),
  };
}
