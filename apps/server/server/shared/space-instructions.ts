import type { DraftId } from "@meridian/contracts";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts/runtime";
import { systemUpdate } from "./system-update.js";

export interface LoadedSpaceInstruction {
  documentId: DocumentId;
  address: string;
  content: string;
}

export interface InstructionTarget {
  /** Resolved document ID when known (read/edit/write/move/binary-read/mini-bash/@-ref/reshow). */
  documentId?: DocumentId;
  /** Canonical Flow URI in the active view (used for fast-path filter, mount prefix, and URI-only fallback). */
  uri: string;
  /** True when the access counts as showing the target itself (any direct read/reshow/@-ref/bash single-file read, or whole-file write). */
  marksSelfShown?: boolean;
}

export interface SpaceInstructionsReader {
  readRoot(input: {
    spaceId: ProjectId;
    personalSpaceId?: ProjectId;
  }): Promise<readonly LoadedSpaceInstruction[]>;

  readForTargets(input: {
    spaceId: ProjectId;
    userId: UserId;
    draftId?: DraftId | null;
    targets: readonly InstructionTarget[];
    /** Checks which of the discovered candidate AGENTS.md documentIds were already shown. */
    alreadyShown(candidateIds: readonly DocumentId[]): Promise<ReadonlySet<DocumentId>>;
  }): Promise<{
    instructions: readonly LoadedSpaceInstruction[];
    /** Loaded instruction IDs plus any unshown self-touched AGENTS.md IDs with marksSelfShown. */
    seenIds: readonly DocumentId[];
  }>;
}

export interface FolderInstructionsLoad {
  /** The folder-instructions section, unwrapped: the caller puts it inside its `<system_update>`. */
  section?: string;
  seenIds: readonly DocumentId[];
}

/** Binds `readForTargets` to one chat's Space, write target, and "already shown" lookup. */
export function folderInstructionsLoader(
  reader: SpaceInstructionsReader,
  chat: { spaceId: ProjectId; userId: UserId; draftId?: DraftId | null },
  alreadyShown: (candidateIds: readonly DocumentId[]) => Promise<ReadonlySet<DocumentId>>,
): (targets: readonly InstructionTarget[]) => Promise<FolderInstructionsLoad> {
  return async (targets) => {
    const loaded = await reader.readForTargets({ ...chat, targets, alreadyShown });
    return {
      ...(loaded.instructions.length > 0
        ? { section: formatFolderInstructionsSection(loaded.instructions) }
        : {}),
      seenIds: loaded.seenIds,
    };
  };
}

const FOLDER_INSTRUCTIONS_HEADER =
  "Folder AGENTS.md files for the folders you just worked in (outermost first; more specific wins; later edits are not resent). Follow them without mentioning that they loaded:";

const [WRAPPED_SYSTEM_UPDATE_PREFIX = "", WRAPPED_SYSTEM_UPDATE_SUFFIX = ""] =
  systemUpdate("\0").split("\0");
const WRAPPED_FOLDER_INSTRUCTIONS_PREFIX = `${WRAPPED_SYSTEM_UPDATE_PREFIX}${FOLDER_INSTRUCTIONS_HEADER}`;

export function formatFolderInstructionsSection(
  instructions: readonly LoadedSpaceInstruction[],
): string {
  return [
    FOLDER_INSTRUCTIONS_HEADER,
    ...instructions.map(({ address, content }) => `## ${address}\n${content}`),
  ].join("\n\n");
}

export function hasAttachedInstructions(
  parts: readonly { type?: unknown; text?: unknown }[],
): boolean {
  if (parts.length < 2) return false;
  const last = parts.at(-1);
  return (
    last?.type === "text" &&
    typeof last.text === "string" &&
    last.text.startsWith(WRAPPED_FOLDER_INSTRUCTIONS_PREFIX) &&
    last.text.endsWith(WRAPPED_SYSTEM_UPDATE_SUFFIX)
  );
}

export function stripAttachedInstructions<T extends { type?: unknown; text?: unknown }>(
  parts: readonly T[],
): T[] {
  return hasAttachedInstructions(parts) ? parts.slice(0, -1) : [...parts];
}
