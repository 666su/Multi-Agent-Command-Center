import type { AccountKey, AccountRecord, GroupChatMessage, ManagerSnapshot } from "./types";

export type OfficeStatus = "working" | "approval" | "error" | "offline" | "unknown" | "unobserved";
export interface OfficeEmployee {
  key: AccountKey;
  alias: string;
  authState: AccountRecord["authState"];
  department: string | null;
  memberships: string[];
  managerOf: string[];
  status: OfficeStatus;
  latest?: GroupChatMessage;
  direct: GroupChatMessage[];
}
export interface OfficeDepartment {
  id: string | null;
  name: string;
  employees: OfficeEmployee[];
}
export const officeKey = (key: AccountKey): string => JSON.stringify([key.providerId, key.uuid]);
const active = new Set(["queued", "sending", "streaming"]);
const matches = (a: AccountKey | null | undefined, b: AccountKey) =>
  !!a && a.providerId === b.providerId && a.uuid === b.uuid;
const latestFirst = (a: GroupChatMessage, b: GroupChatMessage) => b.createdAtMs - a.createdAtMs;
export function buildOfficeModel(snapshot: Pick<ManagerSnapshot, "accounts" | "groupChats" | "cueDirectChats">): OfficeDepartment[] {
  const accounts = snapshot.accounts.filter(a => a.providerId === "muse");
  const groups = snapshot.groupChats.filter(g => g.members.some(m => accounts.some(a => matches(m, a))));
  const departments: OfficeDepartment[] = groups.map(g => ({ id: g.id, name: g.name, employees: [] }));
  const unassigned: OfficeDepartment = { id: null, name: "未分配部门", employees: [] };
  for (const account of accounts) {
    const memberships = groups.filter(g => g.members.some(m => matches(m, account)));
    const managerOf = memberships.filter(g => matches(g.commander, account));
    const primary = managerOf[0] ?? memberships[0];
    const direct = (snapshot.cueDirectChats ?? []).filter(c => c.providerId === account.providerId && c.accountUuid === account.uuid).flatMap(c => c.messages);
    const directReplies = direct.filter(m => m.role === "assistant" && (!m.sender || matches(m.sender, account)));
    const groupReplies = memberships.flatMap(g => g.messages.filter(m => m.role === "assistant" && matches(m.sender, account)));
    const replies = [...directReplies, ...groupReplies].sort(latestFirst);
    const latest = replies[0];
    let status: OfficeStatus;
    if (account.authState === "logged_out" || latest?.status === "needs_auth") status = "offline";
    else if (replies.some(m => m.status === "waiting_approval")) status = "approval";
    else if (replies.some(m => active.has(m.status))) status = "working";
    else if (latest?.status === "error") status = "error";
    else if (account.authState !== "authenticated") status = "unknown";
    else status = "unobserved";
    const employee: OfficeEmployee = { key: { providerId: account.providerId, uuid: account.uuid }, alias: account.alias,
      authState: account.authState, department: primary?.id ?? null, memberships: memberships.map(g => g.name),
      managerOf: managerOf.map(g => g.name), status, latest, direct: direct.slice().sort(latestFirst) };
    (departments.find(d => d.id === primary?.id) ?? unassigned).employees.push(employee);
  }
  return [...departments, unassigned].filter(d => d.employees.length || d.id !== null);
}
