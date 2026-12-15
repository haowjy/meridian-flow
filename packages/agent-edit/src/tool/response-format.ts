import type { InternalWriteResult } from "./internal-result.js";
import {
  type AgentEditBlockGroup,
  type AgentEditCopy,
  type AgentEditResultCommand,
  modelResult,
} from "./model-result.js";
import type { WriteErrorStatus, WriteOutcome, WriteStatus } from "./types.js";

export interface ApplySuccessResponseInput {
  revision?: string | null;
  writeId?: string;
  blocks: AgentEditBlockGroup[];
  deletedBlocks?: readonly string[];
  replacements?: number;
  editCount?: number;
  removedCount?: number;
  shifts?: NonNullable<import("./model-result.js").AgentEditModelPayload["write"]>["shifts"];
  newAheadLinks?: readonly string[];
  documentEmpty?: boolean;
  copiedSources?: AgentEditCopy[];
}

export function formatUnchangedSuccess(): InternalWriteResult {
  return {
    status: "success",
    revision: null,
    model: { unchanged: true },
  };
}

export function formatApplySuccess(input: ApplySuccessResponseInput): InternalWriteResult {
  const { blocks } = input;
  const deletedHashes = input.deletedBlocks ?? [];

  return {
    status: "success",
    revision: input.revision ?? null,
    model: {
      ...(input.writeId || deletedHashes.length > 0 || input.newAheadLinks?.length
        ? {
            write: {
              ...(input.writeId ? { id: input.writeId } : {}),
              ...(input.replacements === undefined ? {} : { replacements: input.replacements }),
              ...(input.editCount === undefined ? {} : { editCount: input.editCount }),
              ...(input.removedCount ? { removedCount: input.removedCount } : {}),
              ...(input.shifts?.length ? { shifts: input.shifts } : {}),
              ...(deletedHashes.length > 0 ? { deletedHashes: [...deletedHashes] } : {}),
              ...(input.newAheadLinks?.length ? { newAheadLinks: [...input.newAheadLinks] } : {}),
            },
          }
        : {}),
      ...(input.copiedSources?.length ? { copied: input.copiedSources } : {}),
      ...(blocks.length > 0 ? { blocks } : {}),
      ...(input.documentEmpty ? { documentEmpty: true } : {}),
    },
    ...(input.writeId ? { writeId: input.writeId } : {}),
  };
}

export function status(
  code: Exclude<WriteStatus, "success">,
  message?: string,
): InternalWriteResult {
  return {
    status: code,
    ...(message ? { model: { message } } : {}),
  };
}

export function toOutcome(
  documentView: string,
  command: AgentEditResultCommand,
  result: InternalWriteResult,
  path?: string,
): WriteOutcome {
  const payload = { ...(path ? { path } : {}), ...result.model };
  return {
    command,
    revision: result.revision ?? null,
    isError: isWriteErrorStatus(result.status),
    ...(result.writeId ? { writeId: result.writeId } : {}),
    ...(result.nodes ? { nodes: result.nodes } : {}),
    ...(result.text !== undefined ? { text: result.text } : {}),
    ...(result.aheadSettlements ? { aheadSettlements: result.aheadSettlements } : {}),
    ...(result.showing ? { showing: result.showing } : {}),
    ...(result.frontier ? { frontier: result.frontier } : {}),
    result: modelResult({ documentView, command, status: result.status, payload }),
    status: result.status,
  };
}

export function isWriteErrorStatus(status: WriteStatus): status is WriteErrorStatus {
  return (
    status === "not_found" ||
    status === "ambiguous_match" ||
    status === "invalid_write" ||
    status === "document_not_found" ||
    status === "partial_failure" ||
    status === "work_archived" ||
    status === "binary_file" ||
    status === "permission_denied" ||
    status === "internal_error"
  );
}
