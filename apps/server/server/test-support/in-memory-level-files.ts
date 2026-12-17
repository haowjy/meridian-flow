import { createHash, randomUUID } from "node:crypto";
import type { AgentsLevel } from "@meridian/contracts/agents";
import { mergeCodeText } from "../domains/collab/domain/code-merge.js";
import type { AgentLevelFiles, FileChange, PackageFolderTrash } from "../domains/packages/index.js";

export interface InMemoryLevelFiles extends AgentLevelFiles, PackageFolderTrash {
  write(level: AgentsLevel, path: string, text: string): void;
  remove(level: AgentsLevel, path: string): void;
}

function parentPaths(path: string) {
  const parts = path.split("/");
  return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

export function createInMemoryLevelFiles(): InMemoryLevelFiles {
  const levels = { user: new Map<string, string>(), project: new Map<string, string>() };
  const folders = { user: new Set<string>(), project: new Set<string>() };
  const trash = new Map<string, string>();
  const obstructed = (level: AgentsLevel, path: string) =>
    folders[level].has(path) || parentPaths(path).some((parent) => levels[level].has(parent));
  const write = (level: AgentsLevel, path: string, text: string) => {
    for (const parent of parentPaths(path)) folders[level].add(parent);
    levels[level].set(path, text);
  };

  return {
    async deleteFolder() {
      throw new Error("Folder Delete needs a tree-backed fixture");
    },
    async restoreFolder() {
      throw new Error("Folder Undo needs a tree-backed fixture");
    },
    async read({ level }) {
      return {
        files: Object.fromEntries(levels[level]),
        problems: {},
        directories: [...folders[level]],
      };
    },
    async prepareFiles({ level, files, restoreDeletes, pruneFolders, keepFolders }) {
      const entries = Object.entries(files);
      const prepared = new Set(
        entries.flatMap(([path, { base, target }]) =>
          base === undefined &&
          target !== undefined &&
          !obstructed(level, path) &&
          !levels[level].has(path)
            ? [path]
            : [],
        ),
      );
      return {
        async applyFiles() {
          const result = Object.fromEntries(
            entries.map(([path, { base, target, deleteDigest }]): [string, FileChange] => {
              const live = levels[level].get(path);
              if (obstructed(level, path)) return [path, { outcome: "skipped", clashes: 1 }];
              if (live === undefined) {
                if (target !== undefined && prepared.has(path)) {
                  write(level, path, target);
                  return [path, { outcome: "created", text: target, clashes: 0 }];
                }
              } else if (base !== undefined || deleteDigest !== undefined) {
                if (target !== undefined) {
                  const merged = mergeCodeText({ base: base as string, live, target });
                  write(level, path, merged.text);
                  return [
                    path,
                    {
                      ...merged,
                      before: live,
                      outcome: merged.text === live ? "unchanged" : "merged",
                    },
                  ];
                }
                if (
                  deleteDigest
                    ? createHash("sha256").update(live).digest("hex") === deleteDigest
                    : live === base
                ) {
                  levels[level].delete(path);
                  const deleteId = randomUUID();
                  trash.set(deleteId, live);
                  return [path, { outcome: "deleted", clashes: 0, deleteId }];
                }
                return [path, { outcome: "kept", text: live, clashes: 0 }];
              }
              return [path, { outcome: "kept", clashes: 0 }];
            }),
          );
          for (const [path, { keepWithFolder }] of entries) {
            const deletion = result[path];
            if (!keepWithFolder || deletion?.outcome !== "deleted" || !deletion.deleteId) continue;
            const prefix = path.slice(0, path.lastIndexOf("/") + 1);
            if (![...levels[level].keys()].some((other) => other.startsWith(prefix))) continue;
            write(level, path, trash.get(deletion.deleteId) as string);
            trash.delete(deletion.deleteId);
            result[path] = { outcome: "kept", clashes: 0 };
          }
          const emptied = new Set(pruneFolders);
          for (const [path, { outcome }] of Object.entries(result)) {
            if (outcome !== "deleted") continue;
            for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1)) {
              emptied.add(path.slice(0, end));
            }
          }
          for (const folder of keepFolders ? [] : emptied) {
            const prefix = `${folder}/`;
            if ([...levels[level].keys()].some((path) => path.startsWith(prefix))) continue;
            for (const path of folders[level]) {
              if (path === folder || path.startsWith(prefix)) folders[level].delete(path);
            }
          }
          for (const [path, deleteId] of Object.entries(restoreDeletes ?? {})) {
            const text = trash.get(deleteId);
            if (text === undefined || levels[level].has(path) || obstructed(level, path)) {
              result[path] = { outcome: "kept", clashes: 0 };
              continue;
            }
            write(level, path, text);
            trash.delete(deleteId);
            result[path] = { outcome: "restored", clashes: 0 };
          }
          return result;
        },
      };
    },
    write,
    remove(level, path) {
      levels[level].delete(path);
    },
  };
}
