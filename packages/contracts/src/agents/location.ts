import type { AddressParts } from "../address.js";
import { readSegment } from "../protocol/entry-segment.js";

export type AgentsLevel = "user" | "project";

export interface AgentsLocation {
  level: AgentsLevel;
  path: string;
}

export const AGENTS_ROOT = ".mars";
export const LEGACY_AGENTS_ROOT = ".agents";

const ROOTS = {
  user: { scheme: "home", path: AGENTS_ROOT },
  project: { scheme: "space", path: AGENTS_ROOT },
} as const satisfies Record<AgentsLevel, { scheme: "space" | "home"; path: string }>;

export function agentsRootOf(level: AgentsLevel): {
  scheme: "space" | "home";
  path: string;
} {
  return ROOTS[level];
}

export function canonicalAgentsPath(path: string): string {
  return path === LEGACY_AGENTS_ROOT || path.startsWith(`${LEGACY_AGENTS_ROOT}/`)
    ? AGENTS_ROOT + path.slice(LEGACY_AGENTS_ROOT.length)
    : path;
}

export function agentsLocationOf({ mount, path }: AddressParts): AgentsLocation | null {
  if (mount.kind !== "space" && mount.kind !== "home") return null;
  const level = mount.kind === "space" ? "project" : "user";
  const canonical = canonicalAgentsPath(path);
  if (canonical === AGENTS_ROOT) return { level, path: "" };
  return canonical.startsWith(`${AGENTS_ROOT}/`)
    ? { level, path: canonical.slice(AGENTS_ROOT.length + 1) }
    : null;
}

/** Package files are retained for action Undo, not offered in document Trash. */
export function isAgentPackagePath(scheme: string | undefined, path: string): boolean {
  if (scheme !== "space" && scheme !== "home") return false;
  const [root, directory] = path.replace(/^\//, "").split("/", 2);
  return (
    root !== undefined &&
    canonicalAgentsPath(readSegment(root).name) === AGENTS_ROOT &&
    directory !== undefined &&
    readSegment(directory).name === "packages"
  );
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
