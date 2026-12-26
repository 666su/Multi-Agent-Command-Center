import { now, uid, parseJson, toJson } from './util.js';
import { getPlatform, PLATFORMS } from './platforms.js';
import { protectSecret, protectField, unprotectField } from './vault.js';

const AUTH_METHODS = new Set(['api-key', 'oauth', 'browser-profile', 'agent-bridge', 'local-session', 'other']);

function publicProxy(value) {
  if (!value) return null;
  try {
    const plain = unprotectField(value);
    const parsed = new URL(plain);
    if (!parsed.hostname) return null;
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    // Unknown or unreadable syntax must never leak credentials.
    return null;
  }
}

export function serializeAccount(row, secretNames = []) {
  if (!row) return null;
  return {
    ...row,
    proxy_url: publicProxy(row.proxy_url),
    has_proxy: Boolean(row.proxy_url),
    enabled: !!row.enabled,
    groups: parseJson(row.groups, []),
    tags: parseJson(row.tags, []),
    capabilities: parseJson(row.capabilities, []),
    secretNames,
  };
}

export function listAccounts(db, query = {}) {
  const rows = db.prepare('SELECT * FROM accounts ORDER BY updated_at DESC').all();
  const names = new Map();
  for (const s of db.prepare('SELECT account_id, name FROM secrets').all()) {
    if (!names.has(s.account_id)) names.set(s.account_id, []);
    names.get(s.account_id).push(s.name);
  }
  let out = rows.map((row) => serializeAccount(row, names.get(row.id) || []));
  const q = String(query.q || '').trim().toLowerCase();
  if (q) {
    out = out.filter((a) => [a.name, a.notes, a.platform, a.proxy_url, ...a.groups, ...a.tags]
      .filter(Boolean).join(' ').toLowerCase().includes(q));
  }
  if (query.platform) out = out.filter((a) => a.platform === query.platform);
  if (query.group) out = out.filter((a) => a.groups.includes(query.group));
  if (query.tag) out = out.filter((a) => a.tags.includes(query.tag));
  return out;
}

export function getAccount(db, id) {
  const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);
  if (!row) return null;
  const secretNames = db.prepare('SELECT name FROM secrets WHERE account_id = ?').all(id).map((s) => s.name);
  return serializeAccount(row, secretNames);
}

export function createAccount(db, input) {
  const platform = getPlatform(input.platform);
  if (!platform) throw new Error(`unknown platform: ${input.platform}`);
  const name = String(input.name || '').trim();
  if (!name) throw new Error('account name is required');
  const authMethod = AUTH_METHODS.has(input.authMethod) ? input.authMethod : (platform.authMethods[0] || 'other');
  const id = uid('acc');
  const t = now();
  db.prepare(`INSERT INTO accounts(id, platform, name, notes, auth_method, status, enabled, groups, tags,
      capabilities, proxy_url, timezone, profile_dir, credential_ref, adapter, health, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, platform.id, name, String(input.notes || ''), authMethod,
    String(input.status || 'disconnected'), input.enabled === false ? 0 : 1,
    toJson(Array.isArray(input.groups) ? input.groups : []),
    toJson(Array.isArray(input.tags) ? input.tags : []),
    toJson(Array.isArray(input.capabilities) && input.capabilities.length ? input.capabilities : platform.capabilities),
    input.proxyUrl ? protectField(String(input.proxyUrl)) : null,
    input.timezone ? String(input.timezone) : null,
    input.profileDir ? String(input.profileDir) : null,
    input.credentialRef ? String(input.credentialRef) : null,
    String(input.adapter || platform.id), 'unknown', t, t,
  );
  return getAccount(db, id);
}

export function updateAccount(db, id, patch) {
  const existing = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);
  if (!existing) throw new Error('account not found');
  const fields = [];
  const values = [];
  const set = (column, value) => { fields.push(`${column} = ?`); values.push(value); };
  if (patch.name !== undefined) set('name', String(patch.name).trim());
  if (patch.notes !== undefined) set('notes', String(patch.notes));
  if (patch.groups !== undefined) set('groups', toJson(Array.isArray(patch.groups) ? patch.groups : []));
  if (patch.tags !== undefined) set('tags', toJson(Array.isArray(patch.tags) ? patch.tags : []));
  if (patch.capabilities !== undefined) set('capabilities', toJson(Array.isArray(patch.capabilities) ? patch.capabilities : []));
  if (patch.proxyUrl !== undefined) {
    const supplied = patch.proxyUrl ? String(patch.proxyUrl) : null;
    // Saving an unchanged masked value must not erase stored credentials.
    if (supplied === null || supplied !== publicProxy(existing.proxy_url) || patch.replaceProxy === true) {
      set('proxy_url', supplied ? protectField(supplied) : null);
    }
  }
  if (patch.timezone !== undefined) set('timezone', patch.timezone ? String(patch.timezone) : null);
  if (patch.profileDir !== undefined) set('profile_dir', patch.profileDir ? String(patch.profileDir) : null);
  if (patch.status !== undefined) set('status', String(patch.status));
  if (patch.enabled !== undefined) set('enabled', patch.enabled ? 1 : 0);
  if (patch.authMethod !== undefined && AUTH_METHODS.has(patch.authMethod)) set('auth_method', patch.authMethod);
  if (patch.error !== undefined) set('error', patch.error ? String(patch.error) : null);
  if (!fields.length) return getAccount(db, id);
  set('updated_at', now());
  db.prepare(`UPDATE accounts SET ${fields.join(', ')} WHERE id = ?`).run(...values, id);
  return getAccount(db, id);
}

export function deleteAccount(db, id) {
  const existing = db.prepare('SELECT id FROM accounts WHERE id = ?').get(id);
  if (!existing) throw new Error('account not found');
  db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
}

export function listSecretNames(db, accountId) {
  return db.prepare('SELECT id, name, created_at, updated_at FROM secrets WHERE account_id = ? ORDER BY name').all(accountId);
}

export function setSecret(db, accountId, name, value) {
  if (!db.prepare('SELECT id FROM accounts WHERE id = ?').get(accountId)) throw new Error('account not found');
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('secret name is required');
  if (!value) throw new Error('secret value is required');
  const ciphertext = protectSecret(value);
  const t = now();
  const existing = db.prepare('SELECT id FROM secrets WHERE account_id = ? AND name = ?').get(accountId, cleanName);
  if (existing) {
    db.prepare('UPDATE secrets SET ciphertext = ?, updated_at = ? WHERE id = ?').run(ciphertext, t, existing.id);
  } else {
    db.prepare('INSERT INTO secrets(id, account_id, name, ciphertext, created_at, updated_at) VALUES(?,?,?,?,?,?)')
      .run(uid('sec'), accountId, cleanName, ciphertext, t, t);
  }
  db.prepare('UPDATE accounts SET credential_ref = ?, updated_at = ? WHERE id = ?').run(`vault:${accountId}`, t, accountId);
  return listSecretNames(db, accountId);
}

export function deleteSecret(db, accountId, name) {
  db.prepare('DELETE FROM secrets WHERE account_id = ? AND name = ?').run(accountId, String(name));
  return listSecretNames(db, accountId);
}

export function accountHealthCheck(db, id) {
  const account = getAccount(db, id);
  if (!account) throw new Error('account not found');
  let status = account.status;
  let health = 'unknown';
  let error = null;
  const platform = getPlatform(account.platform);
  if (account.enabled === false) {
    status = 'disabled';
    health = 'disabled';
  } else if (platform?.kind === 'local-agent') {
    const agents = db.prepare("SELECT id FROM agents WHERE type = 'dsh' AND enabled = 1").all();
    if (agents.length) { status = 'connected'; health = 'ok'; } else { status = 'disconnected'; health = 'missing-agent'; }
  } else if (account.auth_method === 'api-key') {
    if (account.secretNames.length) { status = 'connected'; health = 'configured'; }
    else { status = 'disconnected'; health = 'missing-secret'; error = 'no API key configured'; }
  } else if (account.auth_method === 'browser-profile' || account.auth_method === 'local-session') {
    if (account.profile_dir) { status = 'connected'; health = 'configured'; }
    else { status = 'disconnected'; health = 'missing-profile-dir'; error = 'no profile directory configured'; }
  } else {
    health = 'unverified';
  }
  db.prepare('UPDATE accounts SET status = ?, health = ?, error = ?, last_health_at = ?, updated_at = ? WHERE id = ?')
    .run(status, health, error, now(), now(), id);
  return { accountId: id, status, health, error, verified: health === 'ok' || health === 'configured' };
}

export { PLATFORMS };
