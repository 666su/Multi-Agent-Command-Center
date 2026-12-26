import fs from 'node:fs';
import { DshConnector } from './dsh-connector.js';
import { getSetting } from './db.js';
import { protectField, unprotectField } from './vault.js';
import { getAgent, listAgents, resolveDshPath, updateAgent } from './agents.js';
import { snapshotWorkspace, diffSnapshots, resolveTaskWorkspace, normalizeAllowedRoots } from './workspace.js';
import { replaceArtifacts, listArtifacts } from './artifacts.js';
import { writeAudit as appendAudit } from './audit.js';
import { redactDeep, redactString } from './redact.js';
import { now, uid, parseJson, toJson, truncate, ensureDir } from './util.js';

export const TASK_STATUSES = ['draft', 'queued', 'assigned', 'running', 'waiting', 'reviewing', 'succeeded', 'failed', 'cancelled'];

export const TRANSITIONS = {
  draft: ['queued', 'cancelled'],
  queued: ['assigned', 'cancelled'],
  assigned: ['running', 'cancelled', 'failed'],
  running: ['waiting', 'reviewing', 'succeeded', 'failed', 'cancelled'],
  waiting: ['running', 'cancelled', 'failed'],
  reviewing: ['running', 'succeeded', 'failed', 'cancelled'],
  failed: ['queued'],
  cancelled: ['queued'],
  succeeded: [],
};

export function canTransition(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

export class TaskEngine {
  constructor({ db, config, broadcast, settings }) {
    this.db = db;
    this.config = config;
    this.broadcast = broadcast || (() => {});
    this.settings = settings || {
      get: (key, fallback) => getSetting(db, key, fallback),
    };
    this.running = new Map();
    this.pendingApprovals = new Map();
    this.ticking = false;
    this.closed = false;
    this.timer = null;
    this.sessionCache = { at: 0, data: null };
  }

  start() {
    this.recoverInterrupted();
    this.timer = setInterval(() => this.tick(), 1000);
    if (this.timer.unref) this.timer.unref();
    this.kick();
  }

  async shutdown() {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    for (const [approvalId, entry] of this.pendingApprovals) {
      try { entry.resolve(null); } catch { /* ignore */ }
      this.pendingApprovals.delete(approvalId);
    }
    for (const [, ctx] of this.running) {
      try { ctx.connector?.cancel(ctx.sessionId); } catch { /* ignore */ }
      try { await ctx.connector?.shutdown(); } catch { /* ignore */ }
    }
    this.running.clear();
  }

  recoverInterrupted() {
    const rows = this.db.prepare("SELECT id, status FROM tasks WHERE status IN ('assigned','running','waiting','reviewing')").all();
    for (const row of rows) {
      this.updateTaskFields(row.id, { status: 'failed', error: 'server restarted while task was running', finished_at: now() });
      this.appendEvent(row.id, 'error', { message: 'server restarted while task was running' });
      this.appendEvent(row.id, 'status', { from: row.status, to: 'failed', reason: 'server-restart' });
    }
    // No previous in-memory ACP permission waiter survives a restart.
    for (const row of this.db.prepare("SELECT id, task_id FROM approvals WHERE status = 'pending'").all()) {
      this.db.prepare("UPDATE approvals SET status = 'rejected', decision = 'server-restart', decided_at = ? WHERE id = ?").run(now(), row.id);
      const entry = this.pendingApprovals.get(row.id);
      this.pendingApprovals.delete(row.id);
      entry?.resolve(null);
      this.appendEvent(row.task_id, 'approval', { approvalId: row.id, decision: 'reject', reason: 'server-restart' });
    }
  }

  // ---------- events & persistence ----------

  appendEvent(taskId, type, payload) {
    const safe = redactDeep(payload ?? {});
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM task_events WHERE task_id = ?').get(taskId);
    const seq = (row?.m || 0) + 1;
    const ts = now();
    this.db.prepare('INSERT INTO task_events(task_id, seq, ts, type, payload) VALUES(?,?,?,?,?)')
      .run(taskId, seq, ts, type, toJson(safe));
    const event = { taskId, seq, ts, type, payload: safe };
    this.broadcast('task.event', event);
    return event;
  }

  updateTaskFields(taskId, patch) {
    const fields = [];
    const values = [];
    for (const [key, value] of Object.entries(patch)) {
      fields.push(`${key} = ?`);
      values.push(value);
    }
    fields.push('updated_at = ?');
    values.push(now());
    this.db.prepare(`UPDATE tasks SET ${fields.join(', ')} WHERE id = ?`).run(...values, taskId);
    return this.getTaskRow(taskId);
  }

  getTaskRow(taskId) {
    return this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) || null;
  }

  setStatus(taskId, to, extra = {}) {
    const task = this.getTaskRow(taskId);
    if (!task) throw new Error('task not found');
    if (task.status === to) return this.updateTaskFields(taskId, extra);
    if (!canTransition(task.status, to)) {
      throw new Error(`invalid task transition: ${task.status} -> ${to}`);
    }
    const patch = { ...extra, status: to };
    if (to === 'succeeded' || to === 'failed' || to === 'cancelled') patch.finished_at = now();
    const updated = this.updateTaskFields(taskId, patch);
    this.appendEvent(taskId, 'status', { from: task.status, to });
    this.broadcast('task.status', { taskId, status: to, from: task.status });
    return updated;
  }

  // ---------- public API ----------

  submit(input) {
    const prompt = String(input.prompt || '').trim();
    if (!prompt) throw new Error('prompt is required');
    const approvalPolicy = input.approvalPolicy === 'auto' ? 'auto' : 'ask';
    const agent = input.agentId ? getAgent(this.db, input.agentId) : null;
    if (input.agentId && !agent) throw new Error('agent not found');
    if (input.accountId) {
      const account = this.db.prepare('SELECT id FROM accounts WHERE id = ?').get(input.accountId);
      if (!account) throw new Error('account not found');
    }
    const dependencies = input.dependencies ?? [];
    if (!Array.isArray(dependencies) || dependencies.some(id => typeof id !== 'string' || !id.trim())) throw new Error('dependencies must be an array of task IDs');
    const dependencyIds = [...new Set(dependencies)];
    for (const id of dependencyIds) {
      if (!this.getTaskRow(id)) throw new Error('dependency task not found');
    }
    const taskId = uid('task');
    const workspaceRoot = this.config.workspaceRoot;
    const tasksRoot = this.config.tasksRoot;
    const allowedRoots = normalizeAllowedRoots([...(this.settings.get('allowedRoots', [workspaceRoot]) || []), tasksRoot]);
    const workspace = resolveTaskWorkspace({
      requested: input.workspace,
      allowedRoots,
      tasksRoot,
      taskId,
    });
    const provider = input.provider || agent?.config?.provider || this.settings.get('dsh.provider', 'deepseek-account');
    const model = input.model || agent?.config?.model || this.settings.get('dsh.model', 'deepseek-flash');
    const title = redactString(String(input.title || '').trim() || prompt.split('\n')[0]).slice(0, 60);
    const t = now();
    this.db.prepare(`INSERT INTO tasks(id, title, prompt, status, agent_id, account_id, workspace, provider, model,
        reasoning_effort, approval_policy, priority, parent_id, dependencies, permissions, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      taskId, title, protectField(prompt), 'queued', input.agentId || null, input.accountId || null, workspace,
      provider || null, model || null, input.reasoningEffort || null, approvalPolicy,
      Number(input.priority) || 0, input.parentId || null, toJson(dependencyIds),
      toJson(input.permissions || { workspaceOnly: true }), t, t,
    );
    this.appendEvent(taskId, 'created', {
      title, workspace, agentId: input.agentId || null, provider, model, approvalPolicy,
    });
    appendAudit(this.db, { action: 'task.submit', target: taskId, detail: { title, approvalPolicy, agentId: input.agentId || null } });
    this.kick();
    return this.getTaskDetail(taskId);
  }

  kick() {
    setImmediate(() => this.tick());
  }

  tick() {
    if (this.closed || this.ticking) return;
    this.ticking = true;
    try {
      const queued = this.db.prepare('SELECT * FROM tasks WHERE status = ? ORDER BY priority DESC, created_at ASC').all('queued');
      for (const task of queued) {
        const agent = this.pickAgent(task);
        if (!agent) continue;
        this.setStatus(task.id, 'assigned', { agent_id: agent.id });
        this.appendEvent(task.id, 'assigned', { agentId: agent.id, agentName: agent.name });
        this.runTask(task.id).catch((err) => {
          try {
            this.appendEvent(task.id, 'error', { message: `engine error: ${String(err?.message || err)}` });
          } catch { /* ignore */ }
        });
      }
    } finally {
      this.ticking = false;
    }
  }

  pickAgent(task) {
    const dependencies = parseJson(task.dependencies, null);
    if (!Array.isArray(dependencies) || dependencies.some(id => this.getTaskRow(id)?.status !== 'succeeded')) return null;
    const active = new Map();
    for (const ctx of this.running.values()) {
      active.set(ctx.agentId, (active.get(ctx.agentId) || 0) + 1);
    }
    const usable = (agent) => {
      if (!agent || !agent.enabled || agent.type !== 'dsh') return false;
      if (['disabled', 'error'].includes(agent.status)) return false;
      if ((active.get(agent.id) || 0) >= (agent.concurrency || 1)) return false;
      return true;
    };
    if (task.agent_id) {
      const agent = getAgent(this.db, task.agent_id);
      return usable(agent) ? agent : null;
    }
    const agents = listAgents(this.db).filter((a) => a.type === 'dsh');
    const preferred = agents.filter((a) => usable(a) && a.status === 'idle');
    const fallback = agents.filter((a) => usable(a) && a.status !== 'idle');
    return preferred[0] || fallback[0] || null;
  }

  async runTask(taskId) {
    const task = this.getTaskRow(taskId);
    const agent = getAgent(this.db, task.agent_id);
    if (!agent) {
      this.setStatus(taskId, 'failed', { error: 'assigned agent no longer exists' });
      return;
    }
    const ctx = {
      taskId, agentId: agent.id, connector: null, sessionId: null,
      cancelRequested: false, timedOut: false, finished: false,
      messageText: '', usage: null, toolCalls: [],
    };
    this.running.set(taskId, ctx);
    const updateAgentStatus = (status) => {
      try {
        updateAgent(this.db, agent.id, { status, currentTask: status === 'busy' ? taskId : null });
        this.broadcast('agent.status', { agentId: agent.id, status });
      } catch { /* agent may be deleted */ }
    };
    let timeoutTimer = null;
    try {
      updateAgentStatus('busy');
      this.setStatus(taskId, 'running', { started_at: now() });
      const dshPath = resolveDshPath(this.db, agent, this.settings);
      const connector = new DshConnector({
        dshPath,
        cwd: task.workspace,
        onPermission: (params) => this.handlePermission(task, ctx, params),
      });
      ctx.connector = connector;
      connector.on('update', (params) => this.handleUpdate(task, ctx, params));
      connector.on('stderr', (text) => {
        const clean = redactString(text).trim();
        if (clean) this.appendEvent(taskId, 'log', { stream: 'stderr', text: truncate(clean, 2000) });
      });
      connector.start();
      await connector.initialize();
      if (ctx.cancelRequested) {
        this.setStatus(taskId, 'cancelled', { error: 'cancelled before session started' });
        return;
      }
      const session = await connector.newSession(task.workspace, []);
      ctx.sessionId = session.sessionId;
      this.updateTaskFields(taskId, { session_id: ctx.sessionId });
      this.appendEvent(taskId, 'session', { sessionId: ctx.sessionId });
      if (task.provider && task.model) {
        await connector.setConfigOption(ctx.sessionId, 'model', JSON.stringify([task.provider, task.model]));
        this.appendEvent(taskId, 'model', { provider: task.provider, model: task.model });
      }
      if (task.reasoning_effort) {
        await connector.setConfigOption(ctx.sessionId, 'reasoning_effort', task.reasoning_effort);
      }
      const before = snapshotWorkspace(task.workspace);
      const timeoutMs = Number(this.settings.get('taskTimeoutMs', 30 * 60 * 1000)) || 30 * 60 * 1000;
      timeoutTimer = setTimeout(() => {
        ctx.timedOut = true;
        this.appendEvent(taskId, 'error', { message: `task timeout after ${timeoutMs}ms, requesting cancel` });
        try { connector.cancel(ctx.sessionId); } catch { /* ignore */ }
        setTimeout(() => { try { connector.shutdown(); } catch { /* ignore */ } }, 15000).unref?.();
      }, timeoutMs);
      if (timeoutTimer.unref) timeoutTimer.unref();
      if (ctx.cancelRequested) {
        connector.cancel(ctx.sessionId);
      }
      const promptResult = await connector.prompt(ctx.sessionId, unprotectField(task.prompt));
      if (timeoutTimer) clearTimeout(timeoutTimer);
      timeoutTimer = null;
      if (ctx.timedOut) {
        this.setStatus(taskId, 'failed', { error: 'task timed out' });
        return;
      }
      if (ctx.cancelRequested || promptResult?.stopReason === 'cancelled') {
        this.setStatus(taskId, 'cancelled', { error: ctx.cancelRequested ? 'cancelled by user' : 'cancelled by runtime' });
        this.appendEvent(taskId, 'cancelled', { stopReason: promptResult?.stopReason || 'cancelled' });
        return;
      }
      const after = snapshotWorkspace(task.workspace);
      const changed = diffSnapshots(before, after);
      const artifacts = replaceArtifacts(this.db, taskId, task.workspace, changed);
      const resultText = ctx.messageText.trim();
      this.setStatus(taskId, 'succeeded', { result: protectField(truncate(resultText || '(no assistant text)', 20000)), error: null });
      this.appendEvent(taskId, 'result', {
        stopReason: promptResult?.stopReason || 'end_turn',
        result: truncate(resultText || '(no assistant text)', 20000),
        artifacts: artifacts.map((a) => a.relPath),
        usage: ctx.usage,
      });
      for (const artifact of artifacts) {
        this.appendEvent(taskId, 'artifact', artifact);
      }
    } catch (err) {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      const message = redactString(String(err?.message || err));
      if (ctx.cancelRequested) {
        try { this.setStatus(taskId, 'cancelled', { error: 'cancelled by user' }); } catch { /* ignore */ }
      } else if (ctx.timedOut) {
        try { this.setStatus(taskId, 'failed', { error: 'task timed out' }); } catch { /* ignore */ }
      } else {
        this.appendEvent(taskId, 'error', { message });
        try { this.setStatus(taskId, 'failed', { error: message }); } catch { /* ignore */ }
      }
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      ctx.finished = true;
      this.rejectPendingForTask(taskId);
      try {
        if (ctx.sessionId && ctx.connector && !ctx.connector.closed) {
          await Promise.race([
            ctx.connector.closeSession(ctx.sessionId).catch(() => {}),
            new Promise((resolve) => setTimeout(resolve, 5000)),
          ]);
        }
      } catch { /* ignore */ }
      try { await ctx.connector?.shutdown(); } catch { /* ignore */ }
      this.running.delete(taskId);
      updateAgentStatus('idle');
      this.kick();
    }
  }

  handleUpdate(task, ctx, params) {
    if (ctx.sessionId && params.sessionId && params.sessionId !== ctx.sessionId) return;
    const u = params.update || {};
    const kind = u.sessionUpdate;
    if (kind === 'agent_message_chunk') {
      const text = u.content?.type === 'text' ? u.content.text : '';
      ctx.messageText += text;
      this.appendEvent(task.id, 'update', { sessionUpdate: kind, messageId: u.messageId || null, content: u.content });
    } else if (kind === 'agent_thought_chunk') {
      this.appendEvent(task.id, 'update', { sessionUpdate: kind, messageId: u.messageId || null, content: u.content });
    } else if (kind === 'tool_call') {
      ctx.toolCalls.push({ toolCallId: u.toolCallId, title: u.title, rawInput: u.rawInput });
      this.appendEvent(task.id, 'update', {
        sessionUpdate: kind, toolCallId: u.toolCallId, title: u.title, status: u.status, kind: u.kind, rawInput: u.rawInput,
      });
    } else if (kind === 'tool_call_update') {
      this.appendEvent(task.id, 'update', {
        sessionUpdate: kind, toolCallId: u.toolCallId, status: u.status, content: u.content,
      });
    } else if (kind === 'usage_update') {
      ctx.usage = { used: u.used, size: u.size };
      this.appendEvent(task.id, 'update', { sessionUpdate: kind, used: u.used, size: u.size });
    } else {
      this.appendEvent(task.id, 'update', { sessionUpdate: kind, raw: truncate(JSON.stringify(u), 2000) });
    }
  }

  async handlePermission(task, ctx, params) {
    const options = Array.isArray(params?.options) ? params.options.filter(o => o && typeof o.optionId === 'string' && o.optionId) : [];
    const allow = options.find((o) => o.kind === 'allow_once');
    const reject = options.find((o) => o.kind === 'reject_once');
    if (ctx.finished || ctx.cancelRequested || ctx.timedOut) return null;
    const summary = redactString(truncate(JSON.stringify({
      toolCall: params.toolCall || null,
      options: options.map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind })),
    }), 4000));
    if (task.approval_policy === 'auto') {
      const decision = allow ? 'allow-once' : 'reject';
      this.appendEvent(task.id, 'permission', { auto: true, decision, summary });
      appendAudit(this.db, { action: 'approval.auto', target: task.id, detail: { decision, toolCall: params.toolCall?.toolCallId || null } });
      return allow?.optionId || reject?.optionId || null;
    }
    const approvalId = uid('apr');
    this.db.prepare(`INSERT INTO approvals(id, task_id, request_id, kind, summary, options, status, created_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(
      approvalId, task.id, params.toolCall?.toolCallId || '', 'dsh-permission', summary,
      toJson(options.map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind }))), 'pending', now(),
    );
    this.appendEvent(task.id, 'permission', { approvalId, summary, status: 'pending' });
    this.broadcast('approval', { approvalId, taskId: task.id, status: 'pending' });
    if (this.getTaskRow(task.id)?.status === 'running') {
      try { this.setStatus(task.id, 'waiting', {}); } catch { /* ignore */ }
    }
    return new Promise((resolve) => {
      this.pendingApprovals.set(approvalId, {
        taskId: task.id,
        resolve,
        allowId: allow?.optionId || null,
        rejectId: reject?.optionId || null,
      });
    });
  }

  decideApproval(approvalId, decision) {
    const row = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId);
    if (!row) throw new Error('approval not found');
    if (row.status !== 'pending') throw new Error(`approval already ${row.status}`);
    const entry = this.pendingApprovals.get(approvalId);
    if (!entry) throw new Error('approval no longer has an active runtime');
    const allow = decision === 'allow';
    if (allow && !entry.allowId) throw new Error('runtime did not offer single-use approval');
    const status = allow ? 'allowed' : 'rejected';
    this.db.prepare('UPDATE approvals SET status = ?, decision = ?, decided_at = ? WHERE id = ?')
      .run(status, allow ? 'allow-once' : 'reject-once', now(), approvalId);
    this.pendingApprovals.delete(approvalId);
    if (entry) {
      try { entry.resolve(allow ? entry.allowId : entry.rejectId); } catch { /* ignore */ }
    }
    const task = this.getTaskRow(row.task_id);
    if (task && task.status === 'waiting' && ![...this.pendingApprovals.values()].some(p => p.taskId === row.task_id)) {
      try { this.setStatus(task.id, 'running', {}); } catch { /* ignore */ }
    }
    this.appendEvent(row.task_id, 'approval', { approvalId, decision: allow ? 'allow' : 'reject' });
    this.broadcast('approval', { approvalId, taskId: row.task_id, status });
    appendAudit(this.db, { action: 'approval.decision', target: row.task_id, detail: { approvalId, decision: allow ? 'allow' : 'reject' } });
    return this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId);
  }

  listApprovals(status = null) {
    if (status) return this.db.prepare('SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC').all(status);
    return this.db.prepare('SELECT * FROM approvals ORDER BY created_at DESC LIMIT 200').all();
  }

  cancelTask(taskId) {
    const task = this.getTaskRow(taskId);
    if (!task) throw new Error('task not found');
    if (['queued', 'draft', 'assigned'].includes(task.status)) {
      if (this.running.has(taskId)) {
        const ctx = this.running.get(taskId);
        ctx.cancelRequested = true;
        this.rejectPendingForTask(taskId);
        try { if (ctx.sessionId) ctx.connector?.cancel(ctx.sessionId); } catch { /* ignore */ }
        return this.getTaskDetail(taskId);
      }
      this.setStatus(taskId, 'cancelled', { error: 'cancelled by user' });
      this.appendEvent(taskId, 'cancelled', { reason: 'cancelled before start' });
      appendAudit(this.db, { action: 'task.cancel', target: taskId });
      return this.getTaskDetail(taskId);
    }
    if (['running', 'waiting'].includes(task.status)) {
      const ctx = this.running.get(taskId);
      if (!ctx) {
        this.setStatus(taskId, 'cancelled', { error: 'cancelled by user' });
        return this.getTaskDetail(taskId);
      }
      ctx.cancelRequested = true;
      this.rejectPendingForTask(taskId);
      try { if (ctx.sessionId) ctx.connector?.cancel(ctx.sessionId); } catch { /* ignore */ }
      this.appendEvent(taskId, 'cancel_requested', {});
      appendAudit(this.db, { action: 'task.cancel', target: taskId });
      const safety = setTimeout(() => {
        if (this.running.has(taskId)) {
          try { ctx.connector?.shutdown(); } catch { /* ignore */ }
          if (this.getTaskRow(taskId)?.status !== 'cancelled') {
            try { this.setStatus(taskId, 'cancelled', { error: 'cancelled by user (forced)' }); } catch { /* ignore */ }
          }
        }
      }, 15000);
      if (safety.unref) safety.unref();
      return this.getTaskDetail(taskId);
    }
    throw new Error(`task is ${task.status}; cannot cancel`);
  }

  rejectPendingForTask(taskId) {
    for (const [approvalId, entry] of this.pendingApprovals) {
      if (entry.taskId !== taskId) continue;
      this.db.prepare('UPDATE approvals SET status = ?, decision = ?, decided_at = ? WHERE id = ?')
        .run('rejected', 'reject-once', now(), approvalId);
      this.pendingApprovals.delete(approvalId);
      try { entry.resolve(null); } catch { /* ignore */ }
    }
  }

  retryTask(taskId) {
    const task = this.getTaskRow(taskId);
    if (!task) throw new Error('task not found');
    if (!['failed', 'cancelled'].includes(task.status)) throw new Error(`task is ${task.status}; only failed/cancelled can be retried`);
    this.db.prepare('DELETE FROM artifacts WHERE task_id = ?').run(taskId);
    this.setStatus(taskId, 'queued', {
      error: null, result: null, started_at: null, finished_at: null, session_id: null,
    });
    this.appendEvent(taskId, 'retry', {});
    appendAudit(this.db, { action: 'task.retry', target: taskId });
    this.kick();
    return this.getTaskDetail(taskId);
  }

  getTaskDetail(taskId) {
    const task = this.getTaskRow(taskId);
    if (!task) return null;
    const events = this.db.prepare('SELECT seq, ts, type, payload FROM task_events WHERE task_id = ? ORDER BY seq').all(taskId)
      .map((e) => ({ ...e, payload: parseJson(e.payload, e.payload) }));
    const artifacts = listArtifacts(this.db, taskId);
    const approvals = this.db.prepare('SELECT * FROM approvals WHERE task_id = ? ORDER BY created_at').all(taskId)
      .map((a) => ({ ...a, options: parseJson(a.options, []) }));
    return { ...task, prompt: unprotectField(task.prompt), result: unprotectField(task.result), dependencies: parseJson(task.dependencies, []), permissions: parseJson(task.permissions, {}), events, artifacts, approvals };
  }

  listTasks(query = {}) {
    let rows = this.db.prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT 500').all();
    if (query.status) rows = rows.filter((t) => t.status === query.status);
    if (query.agentId) rows = rows.filter((t) => t.agent_id === query.agentId);
    if (query.accountId) rows = rows.filter((t) => t.account_id === query.accountId);
    rows = rows.map(t => ({ ...t, prompt: unprotectField(t.prompt), result: unprotectField(t.result) }));
    const q = String(query.q || '').trim().toLowerCase();
    if (q) rows = rows.filter((t) => `${t.title} ${t.prompt}`.toLowerCase().includes(q));
    return rows;
  }

  stats() {
    const byStatus = {};
    for (const row of this.db.prepare('SELECT status, COUNT(*) AS n FROM tasks GROUP BY status').all()) byStatus[row.status] = row.n;
    return {
      tasks: { total: this.db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n, byStatus, running: this.running.size },
      accounts: this.db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n,
      agents: this.db.prepare('SELECT COUNT(*) AS n FROM agents').get().n,
      pendingApprovals: this.db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending'").get().n,
    };
  }

  async listDshSessions(cwd = null) {
    const cacheKey = cwd || '*';
    const nowTs = now();
    if (this.sessionCache.data && this.sessionCache.key === cacheKey && nowTs - this.sessionCache.at < 5000) {
      return this.sessionCache.data;
    }
    const dshPath = this.settings.get('dsh.path', this.config.dshPath);
    const connector = new DshConnector({ dshPath, cwd: this.config.workspaceRoot });
    try {
      connector.start();
      await connector.initialize();
      const result = await connector.listSessions(cwd);
      this.sessionCache = { key: cacheKey, at: nowTs, data: result.sessions || [] };
      return result.sessions || [];
    } finally {
      await connector.shutdown();
    }
  }
}
