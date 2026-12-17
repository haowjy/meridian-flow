import type { AgentsLevel } from "@meridian/contracts/agents";
import type { SkillFiles } from "../domain/types.js";

export interface LevelFiles {
  files: SkillFiles;
  problems: Record<string, string>;
  directories: string[];
  unwritten?: ReadonlySet<string>;
  documentIds?: ReadonlyMap<string, string>;
}

export interface ApplyFilesInput {
  level: AgentsLevel;
  userId: string;
  projectId?: string;
  /** Keys are stored paths relative to the level root, not raw repository paths. */
  files: Record<
    string,
    { documentId?: string } & (
      | { base?: string; target?: string; deleteDigest?: never; keepWithFolder?: never }
      | { deleteDigest: string; keepWithFolder: boolean; base?: never; target?: never }
    )
  >;
  restoreDeletes?: Record<string, string>;
  /** A revert acts on files, not their containing folders. */
  keepFolders?: true;
  /** Level-relative folders the operation owns; kept if any document remains within them. */
  pruneFolders?: readonly string[];
}

export interface FileChange {
  outcome: "merged" | "unchanged" | "created" | "deleted" | "restored" | "kept" | "skipped";
  clashes: number;
  documentId?: string;
  text?: string;
  before?: string;
  deleteId?: string;
}

export type FileChanges = Record<string, FileChange>;

export interface AgentLevelFiles {
  read(input: { level: AgentsLevel; userId: string; projectId?: string }): Promise<LevelFiles>;
  prepareFiles(input: ApplyFilesInput): Promise<{ applyFiles(): Promise<FileChanges> }>;
}

type LevelScope = Pick<ApplyFilesInput, "level" | "userId" | "projectId">;

export interface PackageFolderTrash {
  deleteFolder(
    input: LevelScope & { folder: string },
  ): Promise<{ deleteId: string; removed: string[] } | undefined>;
  restoreFolder(input: LevelScope & { deleteId: string }): Promise<boolean>;
}

export const noLevelFiles: AgentLevelFiles = {
  read: async () => ({ files: {}, problems: {}, directories: [] }),
  prepareFiles: async () => ({ applyFiles: async () => ({}) }),
};
