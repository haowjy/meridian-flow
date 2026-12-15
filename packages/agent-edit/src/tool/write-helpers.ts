import type { ParsedContent } from "@meridian/markup";
import { EDIT_FAILED_MESSAGE } from "../apply/types.js";
import type { AgentEditCodecFactory } from "../codec-adapter.js";
import type { DocumentAddress } from "../document-address.js";
import { parseDocumentAddress } from "../document-address.js";
import { isDocumentNotFoundError } from "../ports/document-rooms.js";
import type { RenderedRead } from "../view/document-renderer.js";
import { commandName } from "./command-schema.js";
import { documentNotFound, type InternalWriteResult } from "./internal-result.js";
import type { AgentEditResultCommand } from "./model-result.js";
import { status } from "./response-format.js";
import type { WriteErrorStatus } from "./types.js";

let nextAutoTurnIdNonce = 0;

export function createAutoTurnIdNonce(): string {
  nextAutoTurnIdNonce += 1;
  const instanceId = nextAutoTurnIdNonce.toString(36);
  const randomId =
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${instanceId}-${randomId}`;
}

export function parseFileAddress(command: {
  path: string;
  documentId?: string;
}): ({ ok: true } & DocumentAddress) | { ok: false; message: string } {
  return parseDocumentAddress(command.path, command.documentId);
}

export function errorResponse(
  code: WriteErrorStatus,
  message: string,
  filePath: string,
  documentBlocks?: number,
): InternalWriteResult {
  if (documentBlocks !== undefined) {
    return status(
      code,
      `${message.replace(/\.$/, "")}. ${filePath} has ${documentBlocks === 1 ? "1 block" : `${documentBlocks} blocks`}.`,
    );
  }
  return status(code, message);
}

export function readSuccess(read: RenderedRead): InternalWriteResult {
  return {
    status: "success",
    model: {
      read: {
        format: read.format,
        documentBlocks: read.documentBlocks,
        ...(read.truncated ? { truncated: read.truncated } : {}),
      },
      blocks:
        read.blocks.length > 0
          ? [
              {
                extent: "full",
                relation: "document",
                items: read.blocks,
              },
            ]
          : [],
    },
  };
}

export function writeError(cause: unknown): InternalWriteResult {
  if (isDocumentNotFoundError(cause)) return documentNotFound(cause);
  return status("internal_error", EDIT_FAILED_MESSAGE);
}

export function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function fallbackCommandName(command: unknown): AgentEditResultCommand {
  return commandName(command) ?? "unknown";
}

export function writeSchemaError(error: {
  issues: Array<{ path: PropertyKey[]; message: string }>;
}): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${path}${issue.message}`;
    })
    .join("; ");
}

export function parseForCommand(
  codec: AgentEditCodecFactory,
  content: string,
): { ok: true; parsed: ParsedContent } | { ok: false; message: string } {
  try {
    return { ok: true, parsed: codec.parse(content) };
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : String(cause) };
  }
}
