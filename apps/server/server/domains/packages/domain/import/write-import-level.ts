import { isDeepStrictEqual } from "node:util";
import type {
  AgentLevelFiles,
  ApplyFilesInput,
  FileChanges,
  LevelFiles,
} from "../../ports/agent-level-files.js";
import { agentSlugOf, skillSlugOf } from "../mars.js";
import { dependenciesOf, levelImports } from "./level-imports.js";

export type RunWrite<T> = <R extends T | undefined>(operation: () => Promise<R>) => Promise<R>;
export type ImportScope = Pick<ApplyFilesInput, "level" | "userId" | "projectId">;
export type ImportLevel = ReturnType<typeof levelImports>;

export const failImport = (code: string, message: string) => ({
  ok: false as const,
  error: { code, message },
});

const recordsOf = ({ byFolder }: ImportLevel) =>
  new Map(
    [...byFolder].flatMap(([folder, { text }]) =>
      text === undefined ? [] : [[folder, text] as const],
    ),
  );

const dependenciesAt = ({ held }: ImportLevel) =>
  new Map(
    [...held].map(([name, { folderName, files, record }]) => [
      name,
      {
        folderName,
        dependencies: dependenciesOf(files),
        selection:
          record?.items === undefined
            ? undefined
            : Object.keys(files)
                .filter((path) => agentSlugOf(path) || skillSlugOf(path))
                .sort(),
      },
    ]),
  );

type WritePlan<T> = Pick<ApplyFilesInput, "files" | "pruneFolders"> & {
  recheck?: (current: ImportLevel, live: LevelFiles) => boolean | Promise<boolean>;
  beforeApply?: () => Promise<T | undefined>;
  finish: (result: FileChanges) => Promise<T>;
};

export async function writeImportLevel<T>(
  levelFiles: AgentLevelFiles,
  scope: ImportScope,
  runWrite: RunWrite<T>,
  plan: (here: ImportLevel, live: LevelFiles) => Promise<WritePlan<T> | { answer: T }>,
  { dependencies = false } = {},
): Promise<T | ReturnType<typeof failImport>> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const live = await levelFiles.read(scope);
    const here = levelImports(scope.level, live);
    const step = await plan(here, live);
    if ("answer" in step) return step.answer;
    const { files, pruneFolders, recheck, beforeApply, finish } = step;
    // Fetching upstream and binding new rooms must finish before taking the level write key.
    const prepared = await levelFiles.prepareFiles({ ...scope, files, pruneFolders });
    const outcome = await runWrite(async () => {
      const live = await levelFiles.read(scope);
      const current = levelImports(scope.level, live);
      if (!isDeepStrictEqual(recordsOf(here), recordsOf(current))) return;
      if (dependencies && !isDeepStrictEqual(dependenciesAt(here), dependenciesAt(current))) return;
      if (recheck && !(await recheck(current, live))) return;
      const answer = await beforeApply?.();
      return answer ?? (await finish(await prepared.applyFiles()));
    });
    if (outcome !== undefined) return outcome;
  }
  return failImport("level-changed", "The import graph kept changing. Try again.");
}
