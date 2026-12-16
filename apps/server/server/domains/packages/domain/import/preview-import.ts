import { type AgentsLevel, shownFindings } from "@meridian/contracts/agents";
import type { AgentModels } from "../agent-model.js";
import { isError } from "../compile-package.js";
import { agentsOf, folderOf, type PackageLevels, skillsOf } from "../package-levels.js";
import { nameCatalog, nameFindings } from "../resolve-agent-names.js";
import type { KeepLastGood } from "../save-packages.js";

export async function previewImport(
  {
    levels,
    keepLastGood,
    resolveModels,
  }: {
    levels: PackageLevels;
    keepLastGood: KeepLastGood;
    resolveModels?: (userId: string) => Promise<AgentModels>;
  },
  userId: string,
  input: {
    projectId?: string;
    level: AgentsLevel;
    folderName: string;
    files: Record<string, string>;
    items: { kind: "agent" | "skill"; name: string }[];
    held: ReadonlySet<string>;
    dependencies: Array<{ folderName: string; files: Record<string, string> }>;
  },
) {
  const { level, folderName } = input;
  const [[builtin, user, project], models] = await Promise.all([
    levels.saved(userId, input.projectId),
    resolveModels?.(userId),
  ]);
  const target = level === "project" ? project : user;
  const existing = target.imports.find(({ name }) => name === folderName);
  const folder = folderOf(folderName);
  const pkg = levels.compile({
    coordinate: `${level}/${folder.slice(0, -1)}`,
    files: input.files,
  });
  const { effective, findings } = keepLastGood(
    pkg,
    existing?.package,
    level,
    folder,
    input.held,
    models,
  );
  const others = [builtin, user, project].map((entry) =>
    entry === target
      ? { ...entry, imports: entry.imports.filter((item) => item !== existing) }
      : entry,
  );
  const names = {
    agent: new Set(
      agentsOf(others).flatMap(({ value, contenders }) =>
        (value ? [value] : (contenders ?? []))
          .filter(({ agent }) => agent.definition)
          .map(({ agent }) => agent.slug),
      ),
    ),
    skill: new Set(
      skillsOf(others).flatMap(({ value, contenders }) =>
        (value ? [value] : (contenders ?? []))
          .filter(({ diagnostics }) => !diagnostics.some(isError))
          .map(({ slug }) => slug),
      ),
    ),
  };
  const taken = input.items
    .filter(({ kind, name }) => names[kind].has(name))
    .map(({ kind, name }) => ({ kind, name }));
  if (effective) {
    const dependencyFolders = new Set(input.dependencies.map(({ folderName }) => folderName));
    const after = others.map((entry) =>
      entry.level === level
        ? {
            ...entry,
            imports: [
              ...entry.imports.filter(({ name }) => !dependencyFolders.has(name)),
              ...input.dependencies.map(({ folderName: name, files }) => ({
                name,
                package: levels.compile({
                  coordinate: `${level}/${folderOf(name).slice(0, -1)}`,
                  files,
                }),
              })),
              { name: folderName, package: effective },
            ],
          }
        : entry,
    );
    const catalog = nameCatalog(after);
    findings.push(...nameFindings(catalog, effective));
  }
  return { taken, findings: shownFindings(findings) };
}
