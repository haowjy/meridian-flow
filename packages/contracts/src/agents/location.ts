import type { AddressParts } from "../address.js";
import { readSegment } from "../protocol/entry-segment.js";

export type AgentsLevel = "user" | "project";

export interface AgentsLocation {
  level: AgentsLevel;
  path: string;
}

const ROOTS = {
  user: { scheme: "home", path: ".agents" },
  project: { scheme: "space", path: ".agents" },
} as const satisfies Record<AgentsLevel, { scheme: "space" | "home"; path: string }>;

export function agentsRootOf(level: AgentsLevel): {
  scheme: "space" | "home";
  path: string;
} {
  return ROOTS[level];
}

export function agentsLocationOf({ mount, path }: AddressParts): AgentsLocation | null {
  if (mount.kind !== "space" && mount.kind !== "home") return null;
  const level = mount.kind === "space" ? "project" : "user";
  if (path === ".agents") return { level, path: "" };
  return path.startsWith(".agents/") ? { level, path: path.slice(".agents/".length) } : null;
}

const AGENT_FILE = /^(?:packages\/[^/]+\/)?agents\/([^/]+)\.md$/;
const SKILL_FILE = /^(?:packages\/[^/]+\/)?skills\/([^/]+)\/SKILL\.md$/;

export function agentsFileOf(path: string): { kind: "agent" | "skill"; slug: string } | null {
  if (path.split("/").some((segment) => readSegment(segment).suffix !== undefined)) return null;
  const agent = AGENT_FILE.exec(path)?.[1];
  if (agent) return { kind: "agent", slug: agent };
  const skill = SKILL_FILE.exec(path)?.[1];
  return skill ? { kind: "skill", slug: skill } : null;
}
