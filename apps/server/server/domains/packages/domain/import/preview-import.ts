import { type AgentsLevel, shownFindings } from "@meridian/contracts/agents";
import type { AgentModels } from "../agent-model.js";
import type { PackageLevels } from "../package-levels.js";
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
    folder: string;
    files: Record<string, string>;
    held: ReadonlySet<string>;
  },
) {
  const { level, folder } = input;
  const [existing, models] = await Promise.all([
    levels.readSaves(userId, input.projectId).then((saves) => {
      const id = saves[level].find((save) => save.folder === folder)?.packageRevisionId;
      return id ? levels.savedPackage(id) : undefined;
    }),
    resolveModels?.(userId),
  ]);
  const pkg = levels.compile({
    coordinate: `${level}/${folder.slice(0, -1)}`,
    files: input.files,
  });
  const { findings } = keepLastGood(pkg, existing, level, folder, input.held, models);
  return shownFindings(findings);
}
