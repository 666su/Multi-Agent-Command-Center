import type { AccountKey, AccountRecord, GroupChatMessage, GroupChatRecord, GroupTaskCard, GroupWorkflowMode, ManagerSnapshot } from "./types";

export type OfficeStatus = "working" | "approval" | "error" | "offline" | "unknown" | "unobserved" | "blocked";
export interface OfficeEmployee {
  key: AccountKey;
  alias: string;
  authState: AccountRecord["authState"];
  department: string | null;
  memberships: string[];
  managerOf: string[];
  status: OfficeStatus;
  canMessage: boolean;
  quota: number | null;
  latest?: GroupChatMessage;
  latestSource?: string;
  direct: GroupChatMessage[];
  tasks: GroupTaskCard[];
}
export interface OfficeDepartment {
  id: string | null;
  name: string;
  employees: OfficeEmployee[];
  memberCount: number;
  managerName: string | null;
  mode: GroupWorkflowMode | null;
  tasks: GroupTaskCard[];
}
type OfficeSnapshot = Pick<ManagerSnapshot, "accounts" | "groupChats" | "cueDirectChats"> &
  Partial<Pick<ManagerSnapshot, "conflicts" | "accountErrors" | "providers">>;
export const officeKey = (key: AccountKey): string => JSON.stringify([key.providerId, key.uuid]);
const active = new Set(["queued", "sending", "streaming"]);
const matches = (a: AccountKey | null | undefined, b: AccountKey) =>
  !!a && a.providerId === b.providerId && a.uuid === b.uuid;
const latestFirst = (a: GroupChatMessage, b: GroupChatMessage) => b.createdAtMs - a.createdAtMs;
function append<T>(map:Map<string,T[]>,key:string,value:T):void {
  const current=map.get(key);
  if(current) current.push(value); else map.set(key,[value]);
}

export function filterOfficeStaff(staff: OfficeEmployee[], query: string, status: OfficeStatus | "all", managersOnly: boolean): OfficeEmployee[] {
  const q = query.trim().toLocaleLowerCase();
  return staff.filter(e => (status === "all" || e.status === status) &&
    (!managersOnly || e.managerOf.length > 0) &&
    (!q || [e.alias, ...e.memberships, ...e.managerOf].some(s => s.toLocaleLowerCase().includes(q))));
}

export function buildOfficeModel(snapshot: OfficeSnapshot, now = Date.now()): OfficeDepartment[] {
  const accounts = snapshot.accounts.filter(a => a.providerId === "muse");
  const index = new Map(accounts.map(a => [officeKey(a),a]));
  const groups = snapshot.groupChats.filter(g => g.members.some(m => index.has(officeKey(m))));
  const membershipsByKey = new Map<string,GroupChatRecord[]>();
  const repliesByKey = new Map<string,{message:GroupChatMessage;source:string}[]>();
  const directByKey = new Map<string, GroupChatMessage[]>();
  const tasksByKey = new Map<string,GroupTaskCard[]>();
  // One pass through each conversation and task card, rather than rescan every
  // complete group transcript for every employee on each streaming paint.
  for (const g of groups) {
    const keys = new Set(g.members.map(officeKey).filter(key=>index.has(key)));
    for (const key of keys) append(membershipsByKey,key,g);
    for (const message of g.messages) {
      if (message.role!=="assistant"||!message.sender) continue;
      const key=officeKey(message.sender);
      if (keys.has(key)) append(repliesByKey,key,{message,source:g.name});
    }
    for(const task of g.taskCards??[]) {
      if(!task.currentOwner) continue;
      const key=officeKey(task.currentOwner);
      if(keys.has(key)) append(tasksByKey,key,task);
    }
  }
  for (const chat of snapshot.cueDirectChats??[]) {
    if(chat.providerId!=="muse") continue;
    const key=officeKey({providerId:chat.providerId,uuid:chat.accountUuid});
    if(!index.has(key)) continue;
    for(const message of chat.messages) {
      if(message.role==="assistant"&&message.sender&&officeKey(message.sender)!==key) continue;
      append(directByKey,key,message);
      if(message.role==="assistant") append(repliesByKey,key,{message,source:"私聊"});
    }
  }
  const departments: OfficeDepartment[] = groups.map(g => ({
    id: g.id, name: g.name, employees: [],
    memberCount: new Set(g.members.filter(m=>index.has(officeKey(m))).map(officeKey)).size,
    managerName: g.commander && g.members.some(m=>matches(m,g.commander))
      ? index.get(officeKey(g.commander))?.alias ?? null : null,
    mode: g.workflowMode ?? "parallel", tasks: [...(g.taskCards ?? [])].sort((a,b)=>b.updatedAtMs-a.updatedAtMs),
  }));
  const unassigned: OfficeDepartment = { id: null, name: "未分配部门", employees: [], memberCount: 0, managerName:null, mode:null, tasks:[] };
  const departmentById = new Map(departments.map(d=>[d.id,d]));
  for (const [key,account] of index) {
    const memberships=membershipsByKey.get(key)??[];
    const managerOf = memberships.filter(g => matches(g.commander, account));
    const primary = managerOf[0] ?? memberships[0];
    const direct=directByKey.get(key)??[];
    const replies=(repliesByKey.get(key)??[]).sort((a,b)=>latestFirst(a.message,b.message));
    const latest=replies[0]?.message;
    const tasks=tasksByKey.get(key)??[];
    const expired = typeof account.cookieExpiresAtMs === "number" && account.cookieExpiresAtMs <= now;
    const conflicted = (snapshot.conflicts ?? []).some(c=>c.uuid===account.uuid);
    const disabled = snapshot.providers?.some(p=>p.id===account.providerId&&!p.enabled) ?? false;
    const pageError = snapshot.accountErrors?.some(e=>matches(e,account)) ?? false;
    const canMessage = account.authState === "authenticated" && !expired && !conflicted && !disabled && !pageError && latest?.status !== "needs_auth";
    let status: OfficeStatus;
    if (conflicted || disabled) status = "blocked";
    else if (account.authState === "logged_out" || expired || latest?.status === "needs_auth") status = "offline";
    else if (pageError) status = "error";
    else if (replies.some(m => m.message.status === "waiting_approval")) status = "approval";
    else if (tasks.some(t=>t.status==="blocked")) status = "blocked";
    else if (replies.some(m => active.has(m.message.status)) || tasks.some(t=>t.status==="in_progress")) status = "working";
    else if (latest?.status === "error") status = "error";
    else if (account.authState !== "authenticated") status = "unknown";
    else status = "unobserved";
    const quota = typeof account.quotaPercent === "number" && Number.isFinite(account.quotaPercent)
      ? Math.min(100,Math.max(0,account.quotaPercent)) : null;
    const employee: OfficeEmployee = { key: { providerId: account.providerId, uuid: account.uuid }, alias: account.alias,
      authState: account.authState, department: primary?.id ?? null, memberships: memberships.map(g => g.name),
      managerOf: managerOf.map(g => g.name), status, canMessage, quota, latest, latestSource:replies[0]?.source,
      tasks:tasks.sort((a,b)=>b.updatedAtMs-a.updatedAtMs), direct: direct.slice().sort(latestFirst) };
    (departmentById.get(primary?.id ?? null) ?? unassigned).employees.push(employee);
  }
  unassigned.memberCount = unassigned.employees.length;
  return [...departments, unassigned].filter(d => d.employees.length || d.id !== null);
}
