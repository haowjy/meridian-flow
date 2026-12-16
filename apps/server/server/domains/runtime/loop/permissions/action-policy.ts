import type { AgentPermission } from "@meridian/contracts/agents";
import type { WorkCommand } from "../../tools/core-tools.js";

export type ActionDecision = "allow" | "deny";

export type AgentAction = `work.${WorkCommand["command"]}`;

type PolicyRow = Readonly<Record<AgentPermission, ActionDecision>>;

const WORK_CHANGE = { edit: "allow", read: "deny" } as const;
const ALWAYS = { edit: "allow", read: "allow" } as const;

const ACTIONS: Readonly<Record<AgentAction, PolicyRow>> = {
  "work.create": WORK_CHANGE,
  "work.update": WORK_CHANGE,
  "work.archive": WORK_CHANGE,
  "work.unarchive": WORK_CHANGE,
  "work.delete": WORK_CHANGE,
  "work.switch": WORK_CHANGE,
  "work.write_mode": WORK_CHANGE,
  "work.draft": WORK_CHANGE,
  "work.drafts": ALWAYS,
  "work.list": ALWAYS,
  "work.show": ALWAYS,
};

export function actionPolicy(permission: AgentPermission, action: AgentAction): ActionDecision {
  return ACTIONS[action][permission];
}

export function mayChangeWorks(permission: AgentPermission): boolean {
  return actionPolicy(permission, "work.unarchive") === "allow";
}
