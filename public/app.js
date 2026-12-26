/* Multi-Agent Command Center — local console */
const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Keep the token in every request as well as the cookie: the console may be
// embedded in a third-party iframe (叠号 / Tauri) where cookies are blocked.
const URL_TOKEN = new URLSearchParams(location.search).get('token') || '';
function withToken(path) {
  if (!URL_TOKEN || /[?&]token=/.test(path)) return path;
  return path + (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(URL_TOKEN);
}

const state = {
  platforms: [],
  accounts: [],
  agents: [],
  tasks: [],
  settings: {},
  stats: null,
  artifacts: [],
  selectedTaskId: null,
  selectedTask: null,
  selectedAccountId: null,
  editingAccountId: null,
  selectedAgentId: null,
  platformFilter: '',
  search: '',
  dshSessions: null,
  audit: [],
};

async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {} };
  if (opts.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  const res = await fetch(withToken(path), init);
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text }; }
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}

let toastTimer = null;
function toast(message, isError = false) {
  const el = $('toast');
  el.textContent = message;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3500);
}

function badge(status) {
  return `<span class="badge ${esc(status)}">${esc(status)}</span>`;
}

function fmtTime(ms) {
  if (!ms) return '—';
  try { return new Date(ms).toLocaleString('zh-CN', { hour12: false }); } catch { return String(ms); }
}

// ---------------- tabs ----------------
document.querySelectorAll('#tabs button').forEach((button) => {
  button.addEventListener('click', () => {
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.remove('active'));
    button.classList.add('active');
    document.querySelectorAll('.tab').forEach((tab) => tab.classList.remove('active'));
    $(`tab-${button.dataset.tab}`).classList.add('active');
    if (button.dataset.tab === 'history') loadTasks();
    if (button.dataset.tab === 'artifacts') loadArtifacts();
    if (button.dataset.tab === 'settings') loadSettings();
  });
});

// ---------------- loading ----------------
async function loadPlatforms() {
  state.platforms = await api('/api/platforms');
  renderPlatformList();
  renderPlatformSelect();
}
async function loadAgents() {
  state.agents = await api('/api/agents');
  renderAgents();
  renderTaskAgentSelect();
}
async function loadAccounts() {
  state.accounts = await api('/api/accounts');
  renderAccountList();
  if (state.platforms.length) renderPlatformList();
}
async function loadTasks() {
  state.tasks = await api('/api/tasks');
  renderTaskList();
  renderHistory();
}
async function loadStats() {
  state.stats = await api('/api/stats');
  renderStats();
}
async function loadSettings() {
  state.settings = await api('/api/settings');
  renderSettings();
  loadAudit();
}
async function loadArtifacts() {
  state.artifacts = await api('/api/artifacts');
  renderArtifacts();
}
async function loadAudit() {
  state.audit = await api('/api/audit?limit=100');
  renderAudit();
}

// ---------------- workbench ----------------
function renderAgents() {
  const wb = $('wb-agents');
  if (!state.agents.length) {
    wb.innerHTML = '<div class="hint">暂无 Agent</div>';
  } else {
    wb.innerHTML = state.agents.map((a) => `
      <div class="card" data-agent-id="${esc(a.id)}">
        <div class="title">${esc(a.name)} ${badge(a.status)}</div>
        <div class="sub"><span>${esc(a.type)}</span><span>并发 ${esc(a.concurrency)}</span></div>
      </div>`).join('');
  }
  const list = $('agent-list');
  list.innerHTML = state.agents.map((a) => `
    <div class="card ${state.selectedAgentId === a.id ? 'selected' : ''}" data-agent-id="${esc(a.id)}">
      <div class="title">${esc(a.name)} ${badge(a.status)}</div>
      <div class="sub">
        <span>${esc(a.type)} / ${esc(a.connection)}</span>
        <span>并发 ${esc(a.concurrency)}</span>
        <span>${esc(a.node)}</span>
      </div>
      <div class="sub"><span>${esc((a.capabilities || []).join(' · '))}</span></div>
      ${a.current_task ? `<div class="sub"><span>当前任务 ${esc(a.current_task)}</span></div>` : ''}
      ${a.config?.lastError ? `<div class="sub" style="color:#ff9a93">${esc(a.config.lastError)}</div>` : ''}
    </div>`).join('') || '<div class="hint">暂无 Agent</div>';
}

function renderTaskAgentSelect() {
  const select = $('task-agent');
  const current = select.value;
  select.innerHTML = '<option value="">自动调度</option>' + state.agents
    .filter((a) => a.type === 'dsh')
    .map((a) => `<option value="${esc(a.id)}">${esc(a.name)} (${esc(a.status)})</option>`).join('');
  if (current) select.value = current;
}

function renderStats() {
  const s = state.stats;
  if (!s) return;
  const by = s.tasks.byStatus || {};
  $('wb-stats').innerHTML = `
    <div class="stat"><b>${s.tasks.total}</b><span>任务总数</span></div>
    <div class="stat"><b>${by.running || 0}</b><span>执行中</span></div>
    <div class="stat"><b>${by.succeeded || 0}</b><span>成功</span></div>
    <div class="stat"><b>${by.failed || 0}</b><span>失败</span></div>
    <div class="stat"><b>${by.queued || 0}</b><span>排队</span></div>
    <div class="stat"><b>${s.pendingApprovals || 0}</b><span>待审批</span></div>`;
}

function renderTaskList() {
  const list = $('task-list');
  if (!state.tasks.length) {
    list.innerHTML = '<div class="hint">暂无任务，提交第一个任务吧。</div>';
    return;
  }
  list.innerHTML = state.tasks.map((t) => `
    <div class="card ${state.selectedTaskId === t.id ? 'selected' : ''}" data-task-id="${esc(t.id)}">
      <div class="title">${esc(t.title)}</div>
      <div class="sub">${badge(t.status)}<span>${esc(t.agent_id || '未分配')}</span><span>${esc(fmtTime(t.created_at))}</span></div>
    </div>`).join('');
}

function renderHistory() {
  const list = $('history-list');
  if (!list) return;
  list.innerHTML = state.tasks.map((t) => `
    <div class="card ${state.selectedTaskId === t.id ? 'selected' : ''}" data-task-id="${esc(t.id)}">
      <div class="title">${esc(t.title)}</div>
      <div class="sub">${badge(t.status)}<span>${esc(t.id)}</span><span>${esc(fmtTime(t.created_at))}</span></div>
    </div>`).join('') || '<div class="hint">暂无任务</div>';
}

async function selectTask(taskId) {
  state.selectedTaskId = taskId;
  renderTaskList();
  renderHistory();
  await refreshTaskDetail();
}

async function refreshTaskDetail() {
  if (!state.selectedTaskId) return;
  try {
    const task = await api(`/api/tasks/${state.selectedTaskId}`);
    state.selectedTask = task;
    renderTaskDetail(task);
  } catch (err) {
    toast(err.message, true);
  }
}

function extractContent(content) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((item) => {
      if (item.type === 'content' && item.content) return item.content.text || '';
      if (item.type === 'text') return item.text || '';
      return '';
    }).join('');
  }
  if (content.type === 'text') return content.text || '';
  return JSON.stringify(content);
}

function renderTimeline(events) {
  const el = $('td-timeline');
  let html = '';
  let messageBuf = '';
  let thoughtBuf = '';
  const flushMessage = () => {
    if (messageBuf) { html += `<div class="ev msg">${esc(messageBuf)}</div>`; messageBuf = ''; }
  };
  const flushThought = () => {
    if (thoughtBuf) { html += `<details class="ev thought"><summary>思考</summary>${esc(thoughtBuf)}</details>`; thoughtBuf = ''; }
  };
  for (const ev of events) {
    const p = ev.payload || {};
    if (ev.type === 'update') {
      const kind = p.sessionUpdate;
      if (kind === 'agent_message_chunk') {
        flushThought();
        const text = p.content?.type === 'text' ? p.content.text : extractContent(p.content);
        messageBuf += text;
        continue;
      }
      if (kind === 'agent_thought_chunk') {
        flushMessage();
        const text = p.content?.type === 'text' ? p.content.text : extractContent(p.content);
        thoughtBuf += text;
        continue;
      }
      flushMessage(); flushThought();
      if (kind === 'tool_call') {
        const input = p.rawInput === undefined ? '' : JSON.stringify(p.rawInput, null, 2);
        const statusClass = p.status === 'completed' ? 'succeeded' : p.status === 'failed' ? 'failed' : 'running';
        html += `<div class="ev tool"><div class="tool-title">🔧 ${esc(p.title || 'tool')} <span class="badge ${statusClass}">${esc(p.status || '')}</span></div>${input ? `<pre>${esc(input)}</pre>` : ''}</div>`;
      } else if (kind === 'tool_call_update') {
        const text = extractContent(p.content);
        const statusClass = p.status === 'completed' ? 'succeeded' : p.status === 'failed' ? 'failed' : 'running';
        html += `<div class="ev tool"><div class="tool-title">↳ 工具结果 <span class="badge ${statusClass}">${esc(p.status || '')}</span></div>${text ? `<pre>${esc(text)}</pre>` : ''}</div>`;
      } else if (kind === 'usage_update') {
        html += `<div class="ev usage">上下文 ${esc(p.used)} / ${esc(p.size)}</div>`;
      } else {
        html += `<div class="ev">${esc(kind)} ${esc(p.raw || '')}</div>`;
      }
    } else if (ev.type === 'status') {
      flushMessage(); flushThought();
      html += `<div class="ev status">状态 ${esc(p.from)} → ${esc(p.to)}</div>`;
    } else if (ev.type === 'created') {
      html += `<div class="ev status">任务创建 · 工作区 ${esc(p.workspace || '')}</div>`;
    } else if (ev.type === 'assigned') {
      html += `<div class="ev status">分配给 ${esc(p.agentName || p.agentId || '')}</div>`;
    } else if (ev.type === 'session') {
      html += `<div class="ev status">DSH 会话 ${esc(p.sessionId || '')}</div>`;
    } else if (ev.type === 'model') {
      html += `<div class="ev status">模型 ${esc(p.provider || '')} / ${esc(p.model || '')}</div>`;
    } else if (ev.type === 'permission') {
      flushMessage(); flushThought();
      html += `<div class="ev status">权限请求：${p.auto ? '自动允许' : esc(p.status || '')} ${esc((p.summary || '').slice(0, 300))}</div>`;
    } else if (ev.type === 'approval') {
      html += `<div class="ev status">审批结果：${esc(p.decision || '')}</div>`;
    } else if (ev.type === 'error') {
      flushMessage(); flushThought();
      html += `<div class="ev error">错误：${esc(p.message || '')}</div>`;
    } else if (ev.type === 'log') {
      html += `<div class="ev status">[stderr] ${esc(p.text || '')}</div>`;
    } else if (ev.type === 'result') {
      flushMessage(); flushThought();
      html += `<div class="ev result">完成（${esc(p.stopReason || '')}）</div>`;
    } else if (ev.type === 'cancelled' || ev.type === 'cancel_requested' || ev.type === 'retry') {
      html += `<div class="ev status">${esc(ev.type)}</div>`;
    } else if (ev.type === 'artifact') {
      html += `<div class="ev status">产物 ${esc(p.relPath || '')}</div>`;
    } else {
      html += `<div class="ev status">${esc(ev.type)}</div>`;
    }
  }
  flushMessage(); flushThought();
  el.innerHTML = html || '<div class="hint">暂无事件</div>';
  el.scrollTop = el.scrollHeight;
}

function renderTaskDetail(task) {
  $('task-empty').classList.add('hidden');
  $('task-detail').classList.remove('hidden');
  $('td-title').textContent = task.title;
  $('td-meta').innerHTML = [
    `ID ${esc(task.id)}`,
    `Agent ${esc(task.agent_id || '未分配')}`,
    `工作区 ${esc(task.workspace)}`,
    `模型 ${esc(task.provider || '')}/${esc(task.model || '')}`,
    `审批 ${esc(task.approval_policy)}`,
    `创建 ${esc(fmtTime(task.created_at))}`,
    task.started_at ? `开始 ${esc(fmtTime(task.started_at))}` : null,
    task.finished_at ? `结束 ${esc(fmtTime(task.finished_at))}` : null,
    task.session_id ? `会话 ${esc(task.session_id)}` : null,
  ].filter(Boolean).map((x) => `<span>${x}</span>`).join(' · ');
  $('td-status').textContent = task.status;
  $('td-status').className = `badge ${task.status}`;
  $('btn-cancel').classList.toggle('hidden', !['queued', 'assigned', 'running', 'waiting'].includes(task.status));
  $('btn-retry').classList.toggle('hidden', !['failed', 'cancelled'].includes(task.status));

  const pending = (task.approvals || []).filter((a) => a.status === 'pending');
  const decided = (task.approvals || []).filter((a) => a.status !== 'pending');
  $('td-approvals').innerHTML = pending.map((a) => `
    <div class="approval-card">
      <div><b>需要审批</b> · ${esc(a.kind)} ${a.request_id ? `· ${esc(a.request_id)}` : ''}</div>
      <pre>${esc(a.summary)}</pre>
      <div class="row end">
        <button class="danger" data-approval="${esc(a.id)}" data-decision="reject">拒绝</button>
        <button class="primary" data-approval="${esc(a.id)}" data-decision="allow">允许一次</button>
      </div>
    </div>`).join('') + decided.map((a) => `<div class="ev status">审批 ${esc(a.status)} ${a.request_id ? `· ${esc(a.request_id)}` : ''}</div>`).join('');

  renderTimeline(task.events || []);
  const resultEl = $('td-result');
  if (task.result) {
    resultEl.classList.remove('hidden');
    resultEl.textContent = task.result;
  } else if (task.error) {
    resultEl.classList.remove('hidden');
    resultEl.textContent = `错误：${task.error}`;
  } else {
    resultEl.classList.add('hidden');
  }
  const artifacts = task.artifacts || [];
  $('td-artifacts').innerHTML = artifacts.map((a) => `
    <a class="artifact-chip" href="${esc(withToken(`/api/artifacts/${a.id}/download`))}" target="_blank" rel="noopener">📄 ${esc(a.rel_path)} <span class="muted">${esc(a.kind)} · ${esc(a.size)}B</span></a>`).join('');
}

$('task-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const prompt = $('task-prompt').value.trim();
  if (!prompt) return;
  try {
    const body = {
      title: $('task-title').value.trim() || undefined,
      prompt,
      agentId: $('task-agent').value || undefined,
      workspace: $('task-workspace').value.trim() || undefined,
      approvalPolicy: $('task-approval').value,
      provider: $('task-provider').value.trim() || undefined,
      model: $('task-model').value.trim() || undefined,
    };
    const task = await api('/api/tasks', { method: 'POST', body });
    $('task-title').value = '';
    $('task-prompt').value = '';
    toast('任务已提交');
    await loadTasks();
    await loadStats();
    await selectTask(task.id);
  } catch (err) { toast(err.message, true); }
});

$('task-list').addEventListener('click', (event) => {
  const card = event.target.closest('[data-task-id]');
  if (card) selectTask(card.dataset.taskId);
});
$('history-list').addEventListener('click', (event) => {
  const card = event.target.closest('[data-task-id]');
  if (card) { selectTask(card.dataset.taskId); }
});
$('btn-refresh-tasks').addEventListener('click', () => loadTasks());

$('btn-cancel').addEventListener('click', async () => {
  if (!state.selectedTaskId) return;
  try {
    await api(`/api/tasks/${state.selectedTaskId}/cancel`, { method: 'POST', body: {} });
    toast('已请求取消');
    await refreshTaskDetail();
    await loadTasks();
  } catch (err) { toast(err.message, true); }
});
$('btn-retry').addEventListener('click', async () => {
  if (!state.selectedTaskId) return;
  try {
    await api(`/api/tasks/${state.selectedTaskId}/retry`, { method: 'POST', body: {} });
    toast('已重新排队');
    await refreshTaskDetail();
    await loadTasks();
  } catch (err) { toast(err.message, true); }
});
$('td-approvals').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-approval]');
  if (!button) return;
  try {
    await api(`/api/approvals/${button.dataset.approval}/decision`, { method: 'POST', body: { decision: button.dataset.decision } });
    toast(button.dataset.decision === 'allow' ? '已允许' : '已拒绝');
    await refreshTaskDetail();
  } catch (err) { toast(err.message, true); }
});

// ---------------- accounts ----------------
function renderPlatformList() {
  const el = $('platform-list');
  const counts = {};
  for (const a of state.accounts) counts[a.platform] = (counts[a.platform] || 0) + 1;
  el.innerHTML = `<div class="card ${state.platformFilter === '' ? 'selected' : ''}" data-platform="">全部平台 <span class="muted">(${state.accounts.length})</span></div>` +
    state.platforms.map((p) => `
      <div class="card ${state.platformFilter === p.id ? 'selected' : ''}" data-platform="${esc(p.id)}">
        <div class="title">${esc(p.name)}</div>
        <div class="sub"><span>${esc(p.status)}</span><span>${counts[p.id] || 0} 个账号</span></div>
      </div>`).join('');
}

function renderPlatformSelect() {
  const select = $('acc-platform');
  select.innerHTML = state.platforms.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  updateAuthOptions();
}

function updateAuthOptions() {
  const platform = state.platforms.find((p) => p.id === $('acc-platform').value);
  const select = $('acc-auth');
  const methods = platform?.authMethods?.length ? platform.authMethods : ['api-key', 'browser-profile', 'agent-bridge', 'other'];
  select.innerHTML = methods.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
}

function renderAccountList() {
  const q = state.search.toLowerCase();
  const accounts = state.accounts.filter((a) => {
    if (state.platformFilter && a.platform !== state.platformFilter) return false;
    if (q) {
      const hay = [a.name, a.notes, a.platform, a.proxy_url, ...(a.groups || []), ...(a.tags || [])].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  $('account-list').innerHTML = accounts.map((a) => `
    <div class="card ${state.editingAccountId === a.id ? 'selected' : ''}" data-account-id="${esc(a.id)}">
      <div class="title">${esc(a.name)} ${badge(a.enabled ? a.status : 'disabled')}</div>
      <div class="sub">
        <span>${esc(a.platform)}</span><span>${esc(a.auth_method)}</span>
        ${(a.groups || []).length ? `<span>${esc(a.groups.join(' / '))}</span>` : ''}
        ${(a.tags || []).length ? `<span>#${esc(a.tags.join(' #'))}</span>` : ''}
      </div>
      ${a.notes ? `<div class="sub"><span>${esc(a.notes)}</span></div>` : ''}
    </div>`).join('') || '<div class="hint">暂无账号，点击「+ 新建」。</div>';
}

function resetAccountForm() {
  state.editingAccountId = null;
  $('account-form-title').textContent = '新建账号';
  $('acc-name').value = '';
  $('acc-notes').value = '';
  $('acc-groups').value = '';
  $('acc-tags').value = '';
  $('acc-timezone').value = '';
  $('acc-proxy').value = '';
  $('acc-proxy').dataset.changed = 'false';
  $('acc-proxy').placeholder = '代理（可选，http/socks5）';
  $('acc-profile').value = '';
  $('secret-list').innerHTML = '<div class="hint">保存账号后可添加凭证。</div>';
  renderAccountList();
}

function fillAccountForm(account) {
  state.editingAccountId = account.id;
  $('account-form-title').textContent = `账号配置 · ${account.name}`;
  $('acc-platform').value = account.platform;
  updateAuthOptions();
  $('acc-auth').value = account.auth_method;
  $('acc-name').value = account.name;
  $('acc-notes').value = account.notes || '';
  $('acc-groups').value = (account.groups || []).join(', ');
  $('acc-tags').value = (account.tags || []).join(', ');
  $('acc-timezone').value = account.timezone || '';
  $('acc-proxy').value = account.proxy_url || '';
  $('acc-proxy').dataset.changed = 'false';
  $('acc-proxy').placeholder = account.has_proxy ? '已保存代理；输入新地址替换，清空后保存删除' : '代理（可选，http/socks5）';
  $('acc-profile').value = account.profile_dir || '';
  const secrets = account.secretNames || [];
  $('secret-list').innerHTML = secrets.length
    ? secrets.map((name) => `<div class="card"><div class="title">${esc(name)}</div><div class="sub"><span>已加密保存</span><button class="danger" data-secret="${esc(name)}">删除</button></div></div>`).join('')
    : '<div class="hint">暂无凭证。</div>';
  renderAccountList();
}

$('platform-list').addEventListener('click', (event) => {
  const card = event.target.closest('[data-platform]');
  if (!card) return;
  state.platformFilter = card.dataset.platform;
  renderPlatformList();
  renderAccountList();
});
$('account-list').addEventListener('click', (event) => {
  const card = event.target.closest('[data-account-id]');
  if (!card) return;
  const account = state.accounts.find((a) => a.id === card.dataset.accountId);
  if (account) fillAccountForm(account);
});
$('btn-new-account').addEventListener('click', () => resetAccountForm());
$('account-search').addEventListener('input', (event) => { state.search = event.target.value.trim(); renderAccountList(); });
$('acc-platform').addEventListener('change', updateAuthOptions);

$('acc-proxy').addEventListener('input', () => { $('acc-proxy').dataset.changed = 'true'; });

$('account-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const body = {
      platform: $('acc-platform').value,
      name: $('acc-name').value.trim(),
      notes: $('acc-notes').value.trim(),
      authMethod: $('acc-auth').value,
      groups: $('acc-groups').value.split(',').map((s) => s.trim()).filter(Boolean),
      tags: $('acc-tags').value.split(',').map((s) => s.trim()).filter(Boolean),
      timezone: $('acc-timezone').value.trim() || null,
      proxyUrl: $('acc-proxy').value.trim() || null,
      profileDir: $('acc-profile').value.trim() || null,
    };
    let account;
    if (state.editingAccountId) {
      if ($('acc-proxy').dataset.changed !== 'true') delete body.proxyUrl;
      else body.replaceProxy = true;
      account = await api(`/api/accounts/${state.editingAccountId}`, { method: 'PATCH', body });
      toast('账号已保存');
    } else {
      account = await api('/api/accounts', { method: 'POST', body });
      toast('账号已创建');
    }
    await loadAccounts();
    await loadPlatformListCounts();
    fillAccountForm(account);
  } catch (err) { toast(err.message, true); }
});

async function loadPlatformListCounts() {
  renderPlatformList();
}

$('btn-acc-health').addEventListener('click', async () => {
  if (!state.editingAccountId) return toast('请先保存账号', true);
  try {
    const result = await api(`/api/accounts/${state.editingAccountId}/health`, { method: 'POST', body: {} });
    toast(`健康检查：${result.status} / ${result.health}`);
    await loadAccounts();
    const account = state.accounts.find((a) => a.id === state.editingAccountId);
    if (account) fillAccountForm(account);
  } catch (err) { toast(err.message, true); }
});
$('btn-acc-open').addEventListener('click', async () => {
  if (!state.editingAccountId) return toast('请先保存账号', true);
  try {
    const result = await api(`/api/accounts/${state.editingAccountId}/open`, { method: 'POST', body: {} });
    toast(`已用独立配置打开：${result.profileDir}`);
  } catch (err) { toast(err.message, true); }
});
$('btn-acc-enable').addEventListener('click', async () => {
  if (!state.editingAccountId) return toast('请先保存账号', true);
  const account = state.accounts.find((a) => a.id === state.editingAccountId);
  if (!account) return;
  try {
    await api(`/api/accounts/${state.editingAccountId}/enable`, { method: 'POST', body: { enabled: !account.enabled } });
    await loadAccounts();
    const updated = state.accounts.find((a) => a.id === state.editingAccountId);
    if (updated) fillAccountForm(updated);
    toast(updated?.enabled ? '已启用' : '已停用');
  } catch (err) { toast(err.message, true); }
});
$('btn-acc-delete').addEventListener('click', async () => {
  if (!state.editingAccountId) return;
  if (!confirm('确定删除该账号及其凭证？此操作不可恢复。')) return;
  try {
    await api(`/api/accounts/${state.editingAccountId}`, { method: 'DELETE' });
    await loadAccounts();
    resetAccountForm();
    toast('账号已删除');
  } catch (err) { toast(err.message, true); }
});
$('btn-secret-add').addEventListener('click', async () => {
  if (!state.editingAccountId) return toast('请先保存账号', true);
  const name = $('secret-name').value.trim();
  const value = $('secret-value').value;
  if (!name || !value) return toast('凭证名称和值都不能为空', true);
  try {
    await api(`/api/accounts/${state.editingAccountId}/secrets`, { method: 'POST', body: { name, value } });
    $('secret-name').value = '';
    $('secret-value').value = '';
    await loadAccounts();
    const account = state.accounts.find((a) => a.id === state.editingAccountId);
    if (account) fillAccountForm(account);
    toast('凭证已加密保存');
  } catch (err) { toast(err.message, true); }
});
$('secret-list').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-secret]');
  if (!button || !state.editingAccountId) return;
  if (!confirm(`删除凭证 ${button.dataset.secret}？`)) return;
  try {
    await api(`/api/accounts/${state.editingAccountId}/secrets/${encodeURIComponent(button.dataset.secret)}`, { method: 'DELETE' });
    await loadAccounts();
    const account = state.accounts.find((a) => a.id === state.editingAccountId);
    if (account) fillAccountForm(account);
  } catch (err) { toast(err.message, true); }
});

// ---------------- agents ----------------
$('agent-list').addEventListener('click', (event) => {
  const card = event.target.closest('[data-agent-id]');
  if (!card) return;
  const agent = state.agents.find((a) => a.id === card.dataset.agentId);
  if (!agent) return;
  state.selectedAgentId = agent.id;
  $('agent-form-title').textContent = `Agent 配置 · ${agent.name}`;
  $('agent-name').value = agent.name;
  $('agent-concurrency').value = agent.concurrency;
  $('agent-dsh-path').value = agent.config?.dshPath || '';
  $('agent-provider').value = agent.config?.provider || '';
  $('agent-model').value = agent.config?.model || '';
  $('agent-hint').textContent = `${agent.type} / ${agent.connection} / ${agent.id}`;
  renderAgents();
});

$('agent-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!state.selectedAgentId) return toast('请选择 Agent', true);
  try {
    const patch = {
      name: $('agent-name').value.trim(),
      concurrency: Number($('agent-concurrency').value) || 1,
      config: {
        dshPath: $('agent-dsh-path').value.trim(),
        provider: $('agent-provider').value.trim(),
        model: $('agent-model').value.trim(),
      },
    };
    await api(`/api/agents/${state.selectedAgentId}`, { method: 'PATCH', body: patch });
    await loadAgents();
    toast('Agent 已保存');
  } catch (err) { toast(err.message, true); }
});
$('btn-agent-health').addEventListener('click', async () => {
  if (!state.selectedAgentId) return toast('请选择 Agent', true);
  try {
    toast('探测中…');
    const result = await api(`/api/agents/${state.selectedAgentId}/health`, { method: 'POST', body: {} });
    if (result.ok) toast(`探测成功：${result.probe?.agentInfo?.name || 'ACP'} ${result.probe?.agentInfo?.version || ''}`);
    else toast(`探测失败：${result.error || result.status}`, true);
    await loadAgents();
  } catch (err) { toast(err.message, true); }
});
$('btn-refresh-agents').addEventListener('click', () => loadAgents());

// ---------------- history / artifacts ----------------
$('btn-refresh-history').addEventListener('click', () => loadTasks());
$('btn-dsh-sessions').addEventListener('click', async () => {
  try {
    const sessions = await api('/api/sessions');
    state.dshSessions = sessions;
    $('dsh-sessions').innerHTML = sessions.map((s) => `
      <div class="card sessions">
        <div class="title">${esc(s.sessionId)}</div>
        <div class="sub"><span>${esc(s.cwd || '')}</span></div>
      </div>`).join('') || '<div class="hint">没有可恢复会话</div>';
  } catch (err) { toast(err.message, true); }
});
$('btn-refresh-artifacts').addEventListener('click', () => loadArtifacts());
function renderArtifacts() {
  $('artifact-list').innerHTML = state.artifacts.map((a) => `
    <div class="card">
      <div class="title">${esc(a.rel_path)}</div>
      <div class="sub">
        <span>${esc(a.kind)}</span><span>${esc(a.size)} B</span>
        <span>任务 ${esc(a.task_id)}</span><span>${esc(fmtTime(a.created_at))}</span>
        <a class="artifact-chip" href="${esc(withToken(`/api/artifacts/${a.id}/download`))}" target="_blank" rel="noopener">下载</a>
      </div>
    </div>`).join('') || '<div class="hint">暂无产物</div>';
}

// ---------------- settings / audit ----------------
function renderSettings() {
  const s = state.settings;
  $('set-roots').value = (s.allowedRoots || []).join('\n');
  $('set-dsh-path').value = s.dshPath || '';
  $('set-provider').value = s.dshProvider || '';
  $('set-model').value = s.dshModel || '';
  $('set-timeout').value = s.taskTimeoutMs || '';
}
$('settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: {
        allowedRoots: $('set-roots').value.split('\n').map((s) => s.trim()).filter(Boolean),
        dshPath: $('set-dsh-path').value.trim(),
        dshProvider: $('set-provider').value.trim(),
        dshModel: $('set-model').value.trim(),
        taskTimeoutMs: Number($('set-timeout').value),
      },
    });
    toast('设置已保存');
    await loadSettings();
    await loadAgents();
  } catch (err) { toast(err.message, true); }
});
async function loadPairing() {
  if (!window.mccDesktop) return;
  try {
    if (typeof window.mccDesktop.getMode === 'function') {
      const mode = await window.mccDesktop.getMode();
      if (mode && mode.mode !== 'local') {
        $('desktop-panel').classList.add('hidden');
        return;
      }
    }
    const info = await window.mccDesktop.getPairing();
    $('desktop-panel').classList.remove('hidden');
    $('lan-toggle').checked = !!info.lanAccess;
    const urls = info.urls || [];
    $('pairing-info').innerHTML = info.lanAccess
      ? (urls.length
        ? `<div class="hint">手机 App 配对：地址填下面的局域网地址，令牌填配对令牌。</div>` +
          urls.map((u) => `<div class="card" style="cursor:default"><div class="title">${esc(u)}</div><div class="sub"><span>令牌：</span><code style="word-break:break-all">${esc(info.token || '')}</code></div></div>`).join('') +
          `<div class="row"><button type="button" class="ghost" id="btn-copy-pair">复制配对信息</button></div>`
        : '<div class="hint">未检测到局域网 IPv4 地址；请确认电脑已连接 Wi-Fi/网线。</div>')
      : '<div class="hint">当前仅本机访问。开启后手机 App 才能连接。</div>';
    const copy = $('btn-copy-pair');
    if (copy) copy.onclick = async () => {
      const text = `地址: ${urls[0]}\n令牌: ${info.token}`;
      try { await navigator.clipboard.writeText(text); toast('已复制配对信息'); } catch { toast('复制失败，请手动复制', true); }
    };
  } catch (err) {
    toast(`读取配对信息失败：${err.message}`, true);
  }
}
$('lan-toggle')?.addEventListener('change', async (event) => {
  if (!window.mccDesktop) return;
  try {
    toast(event.target.checked ? '正在开启局域网访问…' : '正在关闭局域网访问…');
    await window.mccDesktop.setLan(event.target.checked);
    setTimeout(() => location.reload(), 900);
  } catch (err) { toast(err.message, true); event.target.checked = !event.target.checked; }
});

function renderAudit() {
  $('audit-list').innerHTML = state.audit.map((a) => `
    <div class="ev status">
      <span class="muted">${esc(fmtTime(a.ts))}</span> · ${esc(a.action)} ${a.target ? `· ${esc(a.target)}` : ''}
      ${a.detail ? `<pre>${esc(a.detail)}</pre>` : ''}
    </div>`).join('') || '<div class="hint">暂无审计记录</div>';
}

// ---------------- SSE / polling ----------------
let debounceTimers = {};
function debounce(name, fn, ms = 250) {
  clearTimeout(debounceTimers[name]);
  debounceTimers[name] = setTimeout(fn, ms);
}
function connectEvents() {
  const source = new EventSource(withToken('/api/events'));
  source.addEventListener('hello', () => { $('conn-text').textContent = '本地 · 已连接'; });
  source.addEventListener('task.event', (event) => {
    const data = JSON.parse(event.data);
    if (data.taskId === state.selectedTaskId) debounce('detail', refreshTaskDetail, 200);
    debounce('tasks', loadTasks, 500);
    debounce('stats', loadStats, 500);
  });
  source.addEventListener('task.status', () => {
    debounce('detail', refreshTaskDetail, 200);
    debounce('tasks', loadTasks, 300);
    debounce('stats', loadStats, 300);
    debounce('agents', loadAgents, 500);
  });
  source.addEventListener('approval', () => {
    debounce('detail', refreshTaskDetail, 200);
    debounce('stats', loadStats, 300);
  });
  source.addEventListener('agent.status', () => debounce('agents', loadAgents, 300));
  source.onerror = () => { $('conn-text').textContent = '本地 · 重连中'; };
  source.onopen = () => { $('conn-text').textContent = '本地 · 已连接'; };
}

setInterval(async () => {
  try {
    const task = state.selectedTask;
    if (task && ['queued', 'assigned', 'running', 'waiting'].includes(task.status)) {
      await refreshTaskDetail();
    }
    await loadStats();
  } catch { /* ignore */ }
}, 5000);

// ---------------- boot ----------------
async function boot() {
  try {
    await Promise.all([loadPlatforms(), loadAgents(), loadAccounts(), loadTasks(), loadStats(), loadSettings(), loadArtifacts()]);
    resetAccountForm();
    if (state.agents[0]) {
      state.selectedAgentId = state.agents[0].id;
      const agent = state.agents[0];
      $('agent-form-title').textContent = `Agent 配置 · ${agent.name}`;
      $('agent-name').value = agent.name;
      $('agent-concurrency').value = agent.concurrency;
      $('agent-dsh-path').value = agent.config?.dshPath || '';
      $('agent-provider').value = agent.config?.provider || '';
      $('agent-model').value = agent.config?.model || '';
      $('agent-hint').textContent = `${agent.type} / ${agent.connection} / ${agent.id}`;
    }
    connectEvents();
    loadPairing();
  } catch (err) {
    toast(`初始化失败：${err.message}`, true);
  }
}
boot();
