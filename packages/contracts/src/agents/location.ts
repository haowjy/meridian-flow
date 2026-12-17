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

const PACKAGES_DIR = "packages/";

export const agentPackageFolder = (name: string): string => `${PACKAGES_DIR}${name}/`;
export const agentPackageName = (folder: string): string => folder.slice(PACKAGES_DIR.length, -1);

export function agentPackageOf(path: string): { folder: string; file: string } | null {
  if (!path.startsWith(PACKAGES_DIR)) return null;
  const slash = path.indexOf("/", PACKAGES_DIR.length);
  const end = slash === -1 ? path.length : slash;
  if (end === PACKAGES_DIR.length) return null;
  return {
    folder: slash === -1 ? `${path}/` : path.slice(0, slash + 1),
    file: slash === -1 ? "" : path.slice(slash + 1),
  };
}

export function agentFilePath<F extends string>(
  folder: F,
  kind: "skill",
  slug: string,
): `${F}skills/${string}/SKILL.md`;
export function agentFilePath(folder: string, kind: "agent" | "skill", slug: string): string;
export function agentFilePath(folder: string, kind: "agent" | "skill", slug: string): string {
  return kind === "agent" ? `${folder}agents/${slug}.md` : `${folder}skills/${slug}/SKILL.md`;
}

const AGENT_FILE = /^agents\/([^/]+)\.md$/;
const SKILL_FILE = /^skills\/([^/]+)\/SKILL\.md$/;

export function agentsFileOf(path: string): { kind: "agent" | "skill"; slug: string } | null {
  if (path.split("/").some((segment) => readSegment(segment).suffix !== undefined)) return null;
  const file = agentPackageOf(path)?.file ?? path;
  const agent = AGENT_FILE.exec(file)?.[1];
  if (agent) return { kind: "agent", slug: agent };
  const skill = SKILL_FILE.exec(file)?.[1];
  return skill ? { kind: "skill", slug: skill } : null;
}
