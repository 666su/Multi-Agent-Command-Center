import type { AccountKey, ManagerSnapshot } from "./types";
import { buildOfficeModel, officeKey, type OfficeEmployee } from "./office-model";
import { escapeHtml as esc } from "./i18n";
import "./office.css";

const labels = { working: "有进行中记录", approval: "待审批", error: "异常", offline: "未登录", unknown: "登录未知", unobserved: "未观察到任务" };
let selected = "";
let flat = false;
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

export function renderOffice(snapshot: ManagerSnapshot): string {
  const departments = buildOfficeModel(snapshot);
  const staff = departments.flatMap(d => d.employees);
  if (!staff.some(e => officeKey(e.key) === selected)) selected = staff[0] ? officeKey(staff[0].key) : "";
  const e = staff.find(e => officeKey(e.key) === selected);
  return `<section class="mcc-office" aria-label="Muse 办公室">
    <header class="office-header"><div><h2>Muse 云端办公室</h2><p data-office-count>${staff.length} 位 Muse · ${departments.filter(d=>d.id!==null).length} 个群聊部门 · ${staff.filter(e=>e.status==="working").length} 位有进行中记录</p></div>
    <button type="button" data-office-camera>${flat ? "3D 视角" : "平面视角"}</button></header>
    <p class="office-caption">状态来自本机同步的会话快照，未观察到任务不等于空闲。云朵展示最新可见回复。</p>
    <div class="office-layout">
    <div class="office-map ${flat ? "office-flat" : ""}">
      <div class="office-ceo"><span>董事长办公室</span><strong>你</strong></div>
      ${!staff.length ? '<p class="office-empty">暂无 Muse 账号，请先在叠号中添加并同步账号。</p>' : ""}
      ${departments.map(d=>`<section class="office-room"><header><strong>${esc(d.name)}</strong><span>${d.employees.length} 人</span></header><div class="office-floor">${d.employees.map(person).join("") || "<p>成员已展示于其他部门</p>"}</div></section>`).join("")}
    </div>
    ${e ? `<aside class="office-chat"><h3>${esc(e.alias || "Muse")}</h3><p data-office-selected-status>${esc(e.managerOf.length ? "经理 · " + e.managerOf.join("、") : "员工")} · ${labels[e.status]}</p>
     <p>所属群聊：${esc(e.memberships.join("、") || "未分配")}</p>
     <h4>最近私聊（当前话题）</h4><div class="office-history">${e.direct.slice(0,20).reverse().map(m=>`<div class="office-message" data-office-message="${esc(m.id)}"><small>${esc(m.role === "user" ? "你" : m.senderName || e.alias)} · ${esc(m.status)}</small><p>${esc(short(m.content || "", 1800))}</p></div>`).join("") || "<p>暂无私聊记录</p>"}</div>
     <form data-office-send><label for="mcc-office-draft">发送给 ${esc(e.alias || "Muse")}</label><textarea id="mcc-office-draft" rows="3" maxlength="20000" placeholder="输入消息" ${pending.has(selected) ? "disabled" : ""}>${esc(drafts.get(selected) ?? "")}</textarea>
     <button type="submit" ${e.authState !== "authenticated" || pending.has(selected) ? "disabled" : ""}>${pending.has(selected) ? "提交中…" : "发送私聊"}</button>
     ${e.authState !== "authenticated" ? "<small>需先确认账号登录。</small>" : ""}
     ${errors.has(selected) ? `<small role="alert">${esc(errors.get(selected)!)}</small>` : ""}</form>
    </aside>` : ""}</div></section>`;
}

export function bindOffice(snapshot: ManagerSnapshot, rerender: () => void, send: (key: AccountKey, content: string) => Promise<boolean>): void {
  const root = document.querySelector<HTMLElement>(".mcc-office");
  if (!root || root.dataset.officeBound) return;
  root.dataset.officeBound = "1";
  root.querySelector("[data-office-camera]")?.addEventListener("click", () => { flat = !flat; rerender(); });
  root.querySelectorAll<HTMLElement>("[data-office-person]").forEach(btn=>btn.addEventListener("click",()=>{ selected = btn.dataset.officePerson ?? ""; rerender(); }));
  const key = selected;
  const input = root.querySelector<HTMLTextAreaElement>("#mcc-office-draft");
  input?.addEventListener("input",()=>{ drafts.set(key,input.value); });
  root.querySelector("form[data-office-send]")?.addEventListener("submit", async event=>{
    event.preventDefault();
    const employee = buildOfficeModel(snapshot).flatMap(d=>d.employees).find(e=>officeKey(e.key)===key);
    const content = input?.value.trim() ?? "";
    if (!employee || employee.authState !== "authenticated" || !content || pending.has(key)) return;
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
