import { type DocumentView, writeCommandName } from "@meridian/agent-edit";
import { documentPathKey, splitDocumentHrefSuffix } from "@meridian/contracts";
import type { DocumentRevisionEvidence } from "@meridian/contracts/protocol";
import type { JsonObject, JsonValue } from "@meridian/contracts/threads";
import {
  type GrepToolResult,
  isGrepResult,
  renderGrepFileList,
  renderGrepFiles,
} from "./grep-result.js";

export type DocumentTextTreatment = "stale" | "reshown" | "history";
export type DocumentRef = Pick<DocumentRevisionEvidence, "documentId" | "uri">;
export interface DocumentTextPolicy {
  kind: "read" | "write";
  elide(
    block: { input?: JsonObject; result?: JsonValue },
    changed: readonly DocumentRef[],
    treatment: DocumentTextTreatment,
  ): { input?: JsonObject; text: string };
}

export function reshownReadStub(documents: string): string {
  return `[Cleared at compaction: the current text of ${documents} is shown after the summary.]`;
}

export function staleReadStub(documents: string): string {
  return `[Cleared at compaction: ${documents} has changed since this read.]`;
}

function documentsLabel(changed: readonly DocumentRef[], input: JsonObject): string {
  const { path, suffix } = splitDocumentHrefSuffix(
    String(input.path ?? input.file_path ?? "This document"),
  );
  return (
    changed.map((ref) => ref.uri ?? ref.documentId).join(", ") || documentPathKey(path) + suffix
  );
}

function readStub(documents: string, treatment: DocumentTextTreatment): string {
  return treatment === "history"
    ? historyReadStub(documents)
    : treatment === "reshown"
      ? reshownReadStub(documents)
      : staleReadStub(documents);
}

export const readDocumentText: DocumentTextPolicy = {
  kind: "read",
  elide({ input = {} }, changed, treatment) {
    const documents = documentsLabel(changed, input);
    return { text: readStub(documents, treatment) };
  },
};

export function showsDocumentText(result: JsonValue | undefined): boolean {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return false;
  return result.status === "returned" || (result.status === "not_found" && "blocks" in result);
}

function mutationDocumentText(tool: "edit" | "write" | "undo"): DocumentTextPolicy {
  return {
    kind: "write",
    elide({ input = {}, result }, changed, treatment) {
      const documents = documentsLabel(changed, input);
      if (tool === "write" && input.command === "read")
        return readDocumentText.elide({ input, result }, changed, treatment);
      const legacy = tool === "write" ? writeCommandName(input) : undefined;
      const command = legacy ?? tool;
      const {
        content: _content,
        find: _find,
        around: _around,
        edits: _edits,
        oldText: _oldText,
        newText: _newText,
        old_string: _oldString,
        new_string: _newString,
        ...kept
      } = input;
      const redact =
        (!legacy && tool !== "undo") ||
        legacy === "create" ||
        legacy === "insert" ||
        legacy === "replace";
      if (showsDocumentText(result)) {
        return {
          ...(redact ? { input: kept } : {}),
          text: `[edit not applied to ${documents} (${command})]`,
        };
      }
      if (treatment === "history") return { text: `[edit applied to ${documents} (${command})]` };
      return {
        ...(redact ? { input: kept } : {}),
        text:
          treatment === "reshown"
            ? `[Cleared at compaction: you edited ${documents} here (${command}); its current text is shown after the summary.]`
            : `[Cleared at compaction: you edited ${documents} here (${command}); it has changed since.]`,
      };
    },
  };
}

export const writeDocumentText = mutationDocumentText("write");
export const editDocumentText = mutationDocumentText("edit");
export const undoDocumentText = mutationDocumentText("undo");

export function grepDocumentText(view: DocumentView): DocumentTextPolicy {
  return {
    kind: "read",
    elide({ input = {}, result }, changed, treatment) {
      if (!isGrepResult(result))
        return { text: `[Cleared at compaction: grep results; grep again for current text]` };
      const grepped = result as unknown as GrepToolResult;
      if (treatment === "history") return { text: renderGrepFileList(grepped) };
      const uris = new Set(changed.map((ref) => ref.uri));
      return {
        text: renderGrepFiles(
          view,
          grepped,
          input,
          (hit) => changed.length === 0 || uris.has(hit.uri),
        ),
      };
    },
  };
}

export function historyReadStub(documents: string): string {
  return `[omitted: ${documents}]`;
}

export const historyDocumentText: DocumentTextPolicy = {
  kind: "read",
  elide(_block, documents, treatment) {
    return {
      text:
        treatment === "history"
          ? "[thread_history output omitted]"
          : `[Cleared at compaction: thread_history output quoting edits to ${documents.map((ref) => ref.uri ?? ref.documentId).join(", ") || "documents"}.]`,
    };
  },
};
