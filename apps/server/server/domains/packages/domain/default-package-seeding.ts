import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentSourceSnapshot } from "./compile-package.js";
import { MANIFEST_PATH, readManifest, rewriteBlock } from "./mars.js";
import type { SkillFiles } from "./types.js";

const LAUNCH_AGENT_PACKAGE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../builtin/launch-agents",
);
const SOURCE_LAUNCH_AGENT_PACKAGE_RELATIVE_PATH =
  "apps/server/server/domains/packages/builtin/launch-agents";

export async function readBuiltinPackages(defaultModel: string): Promise<AgentSourceSnapshot[]> {
  return [
    generalAgentSource(defaultModel),
    await readPackageDir(await resolveLaunchAgentPackageDir()),
  ];
}

async function readPackageDir(dir: string): Promise<AgentSourceSnapshot> {
  const files: SkillFiles = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    const name = path.relative(dir, full).split(path.sep).join("/");
    try {
      files[name] = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(full));
    } catch {
      throw new Error(`Built-in package file ${name} is not valid UTF-8 text`);
    }
  }
  if (files[MANIFEST_PATH] === undefined) throw new Error("Package requires a mars.toml");
  const name = readManifest(files[MANIFEST_PATH]).fields?.name;
  if (!name) throw new Error("mars.toml is missing package.name");
  return { coordinate: name, files };
}

async function resolveLaunchAgentPackageDir(): Promise<string> {
  const dir = await firstExistingPackageDir([
    LAUNCH_AGENT_PACKAGE_DIR,
    ...launchAgentPackageDirCandidates(),
  ]);
  if (!dir) throw new Error("The built-in launch-agents package directory was not found");
  return dir;
}

async function firstExistingPackageDir(candidates: string[]): Promise<string | null> {
  for (const candidate of candidates) {
    try {
      await access(path.join(candidate, "mars.toml"));
      return candidate;
    } catch {
      // Try the next source-relative fallback.
    }
  }
  return null;
}

function launchAgentPackageDirCandidates(): string[] {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  return [
    // The server image copies the package here (apps/server/Dockerfile): the bundle is /app/server/_chunks/*.mjs
    path.resolve(moduleDir, "../../builtin/launch-agents"),
    path.resolve(moduleDir, "../../../server/domains/packages/builtin/launch-agents"),
    path.resolve(moduleDir, "../../../../", SOURCE_LAUNCH_AGENT_PACKAGE_RELATIVE_PATH),
    ...(process.env.MERIDIAN_TASK_DIR
      ? [path.join(process.env.MERIDIAN_TASK_DIR, SOURCE_LAUNCH_AGENT_PACKAGE_RELATIVE_PATH)]
      : []),
    path.resolve(process.cwd(), "server/domains/packages/builtin/launch-agents"),
    path.resolve(process.cwd(), SOURCE_LAUNCH_AGENT_PACKAGE_RELATIVE_PATH),
  ];
}

export function generalAgentSource(model: string): AgentSourceSnapshot {
  const frontmatter = rewriteBlock([
    ["name", "General"],
    ["description", "General-purpose assistant."],
    ["mode", "primary"],
    ["model", model],
  ]);
  return {
    coordinate: "meridian/general",
    files: {
      "mars.toml": '[package]\nname = "meridian-general"\nversion = "0.1.0"\nschema = 1\n',
      "agents/general.md": `---\n${frontmatter}---\n`,
    },
  };
}
