import type { AccountKey, GroupTaskCard, ManagerSnapshot } from "./types";
import { buildOfficeModel, filterOfficeStaff, officeKey, type OfficeEmployee, type OfficeStatus, type OfficeDepartment } from "./office-model";
import { escapeHtml as esc } from "./i18n";
import "./office.css";

const labels = { working: "有进行中记录", approval: "待审批", error: "异常", offline: "未登录", unknown: "登录未知", unobserved: "未观察到任务", blocked: "受阻" };
const taskLabels = { todo: "待办", in_progress: "进行中", blocked: "受阻", done: "完成" };
const modeLabels = { parallel: "并行", review: "评审", a2a_relay: "接力", commander: "指挥官" };
let selected = "";
let flat = false;
let zoom = 1;
let query = "";
let queryDraft = "";
let statusFilter: OfficeStatus | "all" = "all";
let managersOnly = false;
let officeScrollTop = 0;
let officeScrollLeft = 0;
let previousSelection = "";
let historyScrollTop = 0;
const drafts = new Map<string, string>();
const pending = new Set<string>();
const errors = new Map<string, string>();
const short = (s: string, n: number) => Array.from(s).slice(0,n).join("") + (Array.from(s).length > n ? "…" : "");

function person(employee: OfficeEmployee): string {
  const id = officeKey(employee.key);
  const bubble = employee.latest?.content?.trim();
  return `<button type="button" class="office-person ${selected === id ? "office-selected" : ""}" data-office-person="${esc(id)}" aria-pressed="${selected === id}">
    <span class="office-bubble" data-office-bubble>${esc(bubble ? short(bubble, 75) : labels[employee.status])}</span>
    <span class="office-desk"><span class="office-chair"></span><span class="office-monitor"></span><span class="office-avatar ${employee.managerOf.length ? "office-manager" : ""}"><i></i><b></b></span></span>
    <span class="office-name"><i class="office-dot office-${employee.status}"></i>${esc(employee.alias || "Muse")}</span>
    <span class="office-role" data-office-role>${employee.managerOf.length ? "经理" : "员工"} · ${labels[employee.status]}</span>
  </button>`;
}

function formatTime(value: number | undefined): string {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? new Date(value).toLocaleString() : "—";
}

function taskCard(t: GroupTaskCard): string {
  return `<li><span class="office-task-state office-task-${t.status}">${taskLabels[t.status]}</span><strong>${esc(short(t.title || "未命名任务",70))}</strong><small>${esc(t.currentOwnerName || "未分配")} · ${esc(formatTime(t.updatedAtMs))}</small></li>`;
}

function room(d: OfficeDepartment): string {
  const visible = filterOfficeStaff(d.employees,query,statusFilter,managersOnly);
  return `<section class="office-room"><header><div><strong>${esc(d.name)}</strong><small>${d.managerName ? "经理：" + esc(d.managerName) : "未设置 Muse 经理"}${d.mode ? " · " + modeLabels[d.mode] : ""}</small></div><span>${visible.length}/${d.employees.length} 工位 · ${d.memberCount} 成员</span></header>
    <div class="office-floor">${visible.map(person).join("") || '<p class="office-empty">此部门无匹配工位</p>'}</div>
    ${d.id !== null ? `<div class="office-room-bottom"><div class="office-team-stats"><span>任务 ${d.tasks.length}</span><span>进行中 ${d.tasks.filter(t=>t.status==="in_progress").length}</span><span>受阻 ${d.tasks.filter(t=>t.status==="blocked").length}</span></div>
    ${d.tasks.length ? `<ul class="office-task-list">${d.tasks.slice(0,4).map(taskCard).join("")}</ul>` : ""}
    <button type="button" data-office-group="${esc(d.id)}">进入部门群聊</button></div>` : ""}
  </section>`;
}

export function renderOffice(snapshot: ManagerSnapshot): string {
  const oldMap = document.querySelector<HTMLElement>(".office-map");
  if (oldMap) { officeScrollTop = oldMap.scrollTop; officeScrollLeft = oldMap.scrollLeft; }
  const oldHistory = document.querySelector<HTMLElement>(".office-history");
  if (oldHistory && previousSelection === selected) historyScrollTop=oldHistory.scrollTop;
  else historyScrollTop=0;

  const departments = buildOfficeModel(snapshot);
  const staff = departments.flatMap(d => d.employees);
  if (!staff.some(e => officeKey(e.key) === selected)) selected = staff[0] ? officeKey(staff[0].key) : "";
  const e = staff.find(e => officeKey(e.key) === selected);
  previousSelection = selected;
  const matched = filterOfficeStaff(staff,query,statusFilter,managersOnly);
  const totalTasks = departments.reduce((sum,d)=>sum+d.tasks.length,0);
  return `<section class="mcc-office" aria-label="Muse 办公室">
    <header class="office-header"><div><h2>Muse 云端办公室</h2><p data-office-count>${staff.length} 位 Muse · ${departments.filter(d=>d.id!==null).length} 个群聊部门 · ${staff.filter(e=>e.status==="working").length} 位有进行中记录</p></div>
    <div class="office-camera"><button type="button" data-office-camera>${flat ? "3D 视角" : "平面视角"}</button><button type="button" data-office-zoom="-1" aria-label="缩小">−</button><button type="button" data-office-zoom="1" aria-label="放大">+</button></div></header>
    <div class="office-overview">
      <div><strong>${staff.length}</strong><small>真实账号</small></div><div><strong data-office-working>${staff.filter(e=>e.status==="working").length}</strong><small>进行中记录</small></div><div><strong>${staff.filter(e=>e.status==="offline"||e.status==="blocked"||e.status==="error").length}</strong><small>需关注账号</small></div><div><strong>${totalTasks}</strong><small>部门任务卡</small></div></div>
    <form class="office-filters" data-office-filter><label for="mcc-office-search">搜索员工或部门</label><input id="mcc-office-search" type="search" value="${esc(queryDraft)}" placeholder="Muse / 部门" /><button type="submit">搜索</button>
      <label for="mcc-office-status">状态</label><select id="mcc-office-status"><option value="all">全部状态</option>${Object.entries(labels).map(([key,label])=>`<option value="${key}" ${statusFilter===key?"selected":""}>${label}</option>`).join("")}</select>
      <label class="office-check"><input type="checkbox" data-office-managers ${managersOnly?"checked":""}/>仅经理</label><small>${matched.length}/${staff.length} 人</small>
    </form>
    <p class="office-caption">状态来自本机同步的会话快照，未观察到任务不等于空闲。云朵展示最新可见回复。</p>
    <div class="office-layout">
    <div class="office-map ${flat ? "office-flat" : ""}"><div class="office-room-scene" style="--office-zoom:${zoom.toFixed(2)}">
      <div class="office-ceo"><span>董事长办公室</span><strong>你</strong></div>
      ${!staff.length ? '<p class="office-empty">暂无 Muse 账号，请先在叠号中添加并同步账号。</p>' : ""}
      ${departments.map(room).join("")}
    </div></div>
    ${e ? `<aside class="office-chat"><h3>${esc(e.alias || "Muse")}</h3><p data-office-selected-status>${esc(e.managerOf.length ? "经理 · " + e.managerOf.join("、") : "员工")} · ${labels[e.status]}</p>
     <p>所属群聊：${esc(e.memberships.join("、") || "未分配")}</p>
     <div class="office-account-meta"><span>配额：${e.quota===null?"未知":e.quota+"%"}</span><span>最新回复：${esc(e.latestSource||"未观察到")} · ${esc(formatTime(e.latest?.createdAtMs))}</span></div>
     ${e.tasks.length ? `<h4>该员工任务卡</h4><ul class="office-task-list">${e.tasks.slice(0,5).map(taskCard).join("")}</ul>` : ""}
     <h4>最近私聊（当前话题）</h4><div class="office-history">${e.direct.slice(0,20).reverse().map(m=>`<div class="office-message" data-office-message="${esc(m.id)}"><small>${esc(m.role === "user" ? "你" : m.senderName || e.alias)} · ${esc(m.status)}</small><p>${esc(short(m.content || "", 1800))}</p></div>`).join("") || "<p>暂无私聊记录</p>"}</div>
     <form data-office-send><label for="mcc-office-draft">发送给 ${esc(e.alias || "Muse")}</label><textarea id="mcc-office-draft" rows="3" maxlength="20000" placeholder="输入消息" ${pending.has(selected) ? "disabled" : ""}>${esc(drafts.get(selected) ?? "")}</textarea>
     <button type="submit" ${!e.canMessage || pending.has(selected) ? "disabled" : ""}>${pending.has(selected) ? "提交中…" : "发送私聊"}</button>
     ${!e.canMessage ? "<small>账号需确认登录状态、配置或异常后才能发送。</small>" : ""}
     ${errors.has(selected) ? `<small role="alert">${esc(errors.get(selected)!)}</small>` : ""}</form>
    </aside>` : ""}</div></section>`;
}

export function bindOffice(snapshot: ManagerSnapshot, rerender: () => void, send: (key: AccountKey, content: string) => Promise<boolean>, openGroup?: (id: string) => Promise<void>): void {
  const root = document.querySelector<HTMLElement>(".mcc-office");
  if (!root || root.dataset.officeBound) return;
  root.dataset.officeBound = "1";
  const map = root.querySelector<HTMLElement>(".office-map");
  if (map) { map.scrollTop=officeScrollTop; map.scrollLeft=officeScrollLeft; }
  const history = root.querySelector<HTMLElement>(".office-history");
  if (history) history.scrollTop=historyScrollTop;
  const search = root.querySelector<HTMLInputElement>("#mcc-office-search");
  search?.addEventListener("input",()=>{queryDraft=search.value;});
  root.querySelector("[data-office-filter]")?.addEventListener("submit",event=>{event.preventDefault();query=queryDraft;rerender();});
  root.querySelector<HTMLSelectElement>("#mcc-office-status")?.addEventListener("change",event=>{
    const value=(event.target as HTMLSelectElement).value;
    if(value==="all"||Object.prototype.hasOwnProperty.call(labels,value)) statusFilter=value as OfficeStatus|"all";
    rerender();
  });
  root.querySelector<HTMLInputElement>("[data-office-managers]")?.addEventListener("change",event=>{
    managersOnly=(event.target as HTMLInputElement).checked;rerender();
  });
  root.querySelectorAll<HTMLElement>("[data-office-zoom]").forEach(btn=>btn.addEventListener("click",()=>{
    zoom=Math.max(.75,Math.min(1.5,zoom+Number(btn.dataset.officeZoom)*.15));rerender();
  }));
  root.querySelectorAll<HTMLButtonElement>("[data-office-group]").forEach(btn=>{
    if (!openGroup) {btn.disabled=true;return;}
    btn.addEventListener("click",()=>{
      const id=btn.dataset.officeGroup;
      if(id && snapshot.groupChats.some(g=>g.id===id)) void openGroup(id);
    });
  });
  root.querySelector("[data-office-camera]")?.addEventListener("click", () => { flat = !flat; rerender(); });
  root.querySelectorAll<HTMLElement>("[data-office-person]").forEach(btn=>btn.addEventListener("click",()=>{ selected = btn.dataset.officePerson ?? ""; rerender(); }));
  const key = selected;
  const input = root.querySelector<HTMLTextAreaElement>("#mcc-office-draft");
  input?.addEventListener("input",()=>{ drafts.set(key,input.value); });
  root.querySelector("form[data-office-send]")?.addEventListener("submit", async event=>{
    event.preventDefault();
    const employee = buildOfficeModel(snapshot).flatMap(d=>d.employees).find(e=>officeKey(e.key)===key);
    const content = input?.value.trim() ?? "";
    if (!employee || !employee.canMessage || !content || pending.has(key)) return;
    pending.add(key); errors.delete(key); rerender();
    try {
      if (await send(employee.key, content)) {
        if (drafts.get(key)?.trim() === content) drafts.delete(key);
      } else errors.set(key, "提交未获确认，请检查原私聊记录后再重试。");
    } catch { errors.set(key, "提交未获确认，请检查原私聊记录后再重试。"); }
    finally { pending.delete(key); rerender(); }
  });
}

/** Only change visible text on streaming events; keep the active composer and scroll intact. */
export function refreshOfficeStream(snapshot: ManagerSnapshot): void {
  const root = document.querySelector<HTMLElement>(".mcc-office");
  if (!root) return;
  const departments = buildOfficeModel(snapshot);
  const employees = departments.flatMap(d=>d.employees);
  const byKey = new Map(employees.map(e=>[officeKey(e.key),e]));
  const working = root.querySelector("[data-office-working]");
  if (working) working.textContent=String(employees.filter(e=>e.status==="working").length);
  const count = root.querySelector("[data-office-count]");
  if (count) count.textContent = employees.length + " 位 Muse · " + departments.filter(d=>d.id!==null).length + " 个群聊部门 · " + employees.filter(e=>e.status==="working").length + " 位有进行中记录";
  root.querySelectorAll<HTMLElement>("[data-office-person]").forEach(btn=>{
    const e = byKey.get(btn.dataset.officePerson ?? "");
    if (!e) return;
    const bubble = btn.querySelector("[data-office-bubble]");
    if (bubble) bubble.textContent = e.latest?.content?.trim() ? short(e.latest.content,75) : labels[e.status];
    const role = btn.querySelector("[data-office-role]");
    if (role) role.textContent = (e.managerOf.length ? "经理" : "员工") + " · " + labels[e.status];
    const dot = btn.querySelector(".office-dot");
    if (dot) dot.className = "office-dot office-" + e.status;
  });
  const e = byKey.get(selected);
  if (!e) return;
  const status = root.querySelector("[data-office-selected-status]");
  if (status) status.textContent = (e.managerOf.length ? "经理 · " + e.managerOf.join("、") : "员工") + " · " + labels[e.status];
  const byId = new Map(e.direct.slice(0,20).map(m=>[m.id,m]));
  root.querySelectorAll<HTMLElement>("[data-office-message]").forEach(node=>{
    const m = byId.get(node.dataset.officeMessage ?? "");
    const content = node.querySelector("p");
    if (m && content) content.textContent = short(m.content || "",1800);
    const label = node.querySelector("small");
    if (m && label) label.textContent = (m.role === "user" ? "你" : m.senderName || e.alias) + " · " + m.status;
  });
}
