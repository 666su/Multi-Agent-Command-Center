import { now, uid, parseJson, toJson } from './util.js';
import { DshConnector } from './dsh-connector.js';

export function serializeAgent(row) {
  if (!row) return null;
  return {
    ...row,
    enabled: !!row.enabled,
    capabilities: parseJson(row.capabilities, []),
    workdirs: parseJson(row.workdirs, []),
    permissions: parseJson(row.permissions, {}),
    config: parseJson(row.config, {}),
  };
}

export function listAgents(db) {
  return db.prepare('SELECT * FROM agents ORDER BY created_at').all().map(serializeAgent);
}

export function getAgent(db, id) {
  return serializeAgent(db.prepare('SELECT * FROM agents WHERE id = ?').get(id));
}

export function createAgent(db, input) {
  const name = String(input.name || '').trim();
  const type = String(input.type || '').trim();
  const connection = String(input.connection || '').trim();
  if (!name) throw new Error('agent name is required');
  if (!type) throw new Error('agent type is required');
  if (!connection) throw new Error('agent connection is required');
  const id = input.id ? String(input.id) : uid('agent');
  const t = now();
  db.prepare(`INSERT INTO agents(id, name, type, platform, connection, node, capabilities, workdirs, status,
      concurrency, permissions, last_heartbeat, current_task, enabled, config, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, name, type, input.platform || type, connection, input.node || 'local',
    toJson(Array.isArray(input.capabilities) ? input.capabilities : []),
    toJson(Array.isArray(input.workdirs) ? input.workdirs : []),
    input.status || 'offline',
    Number(input.concurrency) > 0 ? Number(input.concurrency) : 1,
    toJson(input.permissions || { workspaceOnly: true }),
    null, null, input.enabled === false ? 0 : 1,
    toJson(input.config || {}), t, t,
  );
  return getAgent(db, id);
}

export function updateAgent(db, id, patch) {
  const existing = db.prepare('SELECT * FROM agents WHERE id = ?').get(id);
  if (!existing) throw new Error('agent not found');
  const fields = [];
  const values = [];
  const set = (column, value) => { fields.push(`${column} = ?`); values.push(value); };
  if (patch.name !== undefined) set('name', String(patch.name));
  if (patch.type !== undefined) set('type', String(patch.type));
  if (patch.platform !== undefined) set('platform', patch.platform ? String(patch.platform) : null);
  if (patch.connection !== undefined) set('connection', String(patch.connection));
  if (patch.node !== undefined) set('node', String(patch.node));
  if (patch.capabilities !== undefined) set('capabilities', toJson(Array.isArray(patch.capabilities) ? patch.capabilities : []));
  if (patch.workdirs !== undefined) set('workdirs', toJson(Array.isArray(patch.workdirs) ? patch.workdirs : []));
  if (patch.status !== undefined) set('status', String(patch.status));
  if (patch.concurrency !== undefined) set('concurrency', Math.max(1, Number(patch.concurrency) || 1));
  if (patch.permissions !== undefined) set('permissions', toJson(patch.permissions));
  if (patch.currentTask !== undefined) set('current_task', patch.currentTask || null);
  if (patch.enabled !== undefined) set('enabled', patch.enabled ? 1 : 0);
  if (patch.config !== undefined) set('config', toJson({ ...parseJson(existing.config, {}), ...patch.config }));
  if (!fields.length) return getAgent(db, id);
  set('updated_at', now());
  db.prepare(`UPDATE agents SET ${fields.join(', ')} WHERE id = ?`).run(...values, id);
  return getAgent(db, id);
}

export function deleteAgent(db, id) {
  const existing = db.prepare('SELECT id FROM agents WHERE id = ?').get(id);
  if (!existing) throw new Error('agent not found');
  db.prepare('DELETE FROM agents WHERE id = ?').run(id);
}

export function resolveDshPath(db, agent, settings) {
  return agent?.config?.dshPath
    || settings.get('dsh.path')
    || process.env.MCC_DSH_PATH
    || 'dsh';
}

export async function agentHealthCheck(db, id, settings, workspaceRoot) {
  const agent = getAgent(db, id);
  if (!agent) throw new Error('agent not found');
  if (agent.type !== 'dsh') {
    updateAgent(db, id, { status: 'offline' });
    return { agentId: id, ok: false, status: 'offline', error: `health check not implemented for agent type: ${agent.type}` };
  }
  const dshPath = resolveDshPath(db, agent, settings);
  try {
    const probe = await DshConnector.probe(dshPath, workspaceRoot);
    db.prepare('UPDATE agents SET status = ?, last_heartbeat = ?, updated_at = ? WHERE id = ?')
      .run('idle', now(), now(), id);
    return { agentId: id, ok: true, status: 'idle', probe };
  } catch (err) {
    const message = String(err?.message || err);
    updateAgent(db, id, { status: 'error', config: { lastError: message } });
    return { agentId: id, ok: false, status: 'error', error: message };
  }
}
