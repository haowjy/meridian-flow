import type { DraftId } from "@meridian/contracts";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts/runtime";
import type { JsonObject } from "@meridian/contracts/threads";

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

export function formatFolderInstructionsUpdate(
  instructions: readonly LoadedSpaceInstruction[],
): string {
  const body = [
    "Folder instructions loaded on access (more specific scope wins where instructions disagree; later edits are not resent):",
    ...instructions.map(({ address, content }) => `## ${address}\n${content}`),
  ].join("\n\n");
  return `<system_update>\n${body}\n</system_update>`;
}

export function stripAttachedInstructions<T>(
  parts: readonly T[],
  metadata: JsonObject | undefined,
): T[] {
  if (metadata?.attachedInstructions === true && parts.length > 0) {
    return parts.slice(0, -1);
  }
  return [...parts];
}

export function withoutAttachedInstructions(
  metadata: JsonObject | undefined,
): JsonObject | undefined {
  if (!metadata || !("attachedInstructions" in metadata)) return metadata;
  const { attachedInstructions: _, ...rest } = metadata;
  return rest;
}
