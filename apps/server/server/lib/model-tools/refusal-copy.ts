import { removerName } from "@meridian/agent-edit/integration";
import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import { CONTEXT_URI_SCHEMES, contextRootUri, modelAddress } from "@meridian/contracts/context-uri";
import type { ContextError } from "@meridian/contracts/protocol";
import { deletionRestorableDays } from "@meridian/contracts/retention";
import type { FileAccessDenied } from "../../domains/file-policy/index.js";
import { SKILLS_URI_ROOT } from "../../domains/runtime/index.js";
import type { Gone, Reached } from "./shown-paths.js";

type Refusal =
  | { kind: "context"; error: ContextError; missingFolderAt?: string }
  | {
      kind: "file_access";
      reason: Exclude<FileAccessDenied["reason"], "not_found">;
      facts: FileAccessDenied["facts"];
    }
  | { kind: "work_lookup"; message: string }
  | { kind: "work_archived"; handle: string }
  | { kind: "work_deleted"; handle: string | null; deletedAt: string | null }
  | { kind: "work_unavailable"; handle: string | null }
  | { kind: "current_work_unavailable" }
  | { kind: "no_work_missing" }
  | { kind: "work_read_only" }
  | { kind: "chat_unavailable" }
  | { kind: "thread_missing"; id: string }
  | { kind: "undo_closed"; why: ClosedOwnerWhy | undefined }
  | { kind: "undo_gone"; command: "undo" | "revert"; purged: boolean }
  | { kind: "undo_insufficient"; available: number; requested: number; path: string }
  | { kind: "tree_source_missing" }
  | { kind: "copy_source_unavailable"; path: string; inTrash: boolean }
  | { kind: "nothing_copied"; source: string }
  | { kind: "nothing_moved_or_copied"; sources: string[] }
  | { kind: "document_id_missing"; path?: string }
  | { kind: "destination_fragment"; command: "create" | "copy" }
  | { kind: "binary_as_text"; action: "read" | "edit" }
  | { kind: "binary_blocks" }
  | { kind: "binary_copy_selection"; field: "#fragment" | "from.in" }
  | { kind: "file_unreadable" }
  | { kind: "binary_edits"; name: string }
  | { kind: "binary_rejected"; name: string; reason: string }
  | { kind: "reference_unavailable" }
  | { kind: "grep_invalid"; field: "pattern" | "glob"; reason: string };

const roots = [...CONTEXT_URI_SCHEMES.map((scheme) => contextRootUri(scheme)), SKILLS_URI_ROOT]
  .map(modelAddress)
  .join(", ");

function contextRefusal(error: ContextError, missingFolderAt?: string): string {
  const path = modelAddress(error.uri);
  switch (error.code) {
    case "invalid_uri":
      if (error.unknownScheme !== undefined)
        return `Unknown scheme "${error.unknownScheme}". Use one of these schemes: ${roots}.`;
      return error.workHandle === undefined
        ? error.reason
        : `${error.reason} Use ls scratch://@ to find a Work's notes.`;
    case "not_found":
      return missingFolderAt === undefined
        ? `No file or folder at ${path}. Use ls to check the path.`
        : `No folder at ${modelAddress(missingFolderAt)}. Writing a file under this path creates the folder.`;
    case "destination_missing":
      return `No destination folder at ${path}. Use ls to find a destination.`;
    case "permission_denied":
      return `This operation isn't allowed at ${path}. Use ls to check the available paths.`;
    case "command_conflict":
      return `This command already names a different operation at ${path}. Make a new tool call if you meant a different operation.`;
    case "conflict":
      return `This operation conflicts with another change at ${path}.`;
    case "invalid_operation":
      return error.message ?? `This operation isn't supported at ${path}. Choose a different path.`;
    case "invalid_name":
    case "io_error":
      return error.message;
  }
}

export function refusalMessage(refusal: Refusal): string {
  switch (refusal.kind) {
    case "context":
      return contextRefusal(refusal.error, refusal.missingFolderAt);
    case "file_access": {
      const { reason, facts } = refusal;
      if (reason === "uploads_read_only") {
        return "Files in uploads:// are read-only. Read the file or copy it to an editable folder.";
      }
      if (reason === "agent_read_only") {
        return facts?.contentScheme === "scratch"
          ? "You can't change another Work's or chat's Scratch with read permission. Write to this chat's scratch:// instead."
          : "You can't make that change with read permission. Write to this chat's scratch:// instead.";
      }
      return "You can't make that change here. Use ls to find an editable path.";
    }
    case "work_lookup":
      return `${refusal.message} Use a Work handle from work list.`;
    case "work_archived":
      return `Work ${refusal.handle} is archived. Use work unarchive before switching to it, or choose an active Work.`;
    case "work_deleted": {
      const days = deletionRestorableDays(refusal.deletedAt);
      const work = refusal.handle ? `Work ${refusal.handle}` : "That Work";
      if (days === null) return `${work} was deleted. Choose an active Work from work list.`;
      return `${work} was deleted; restorable for ${days} ${days === 1 ? "day" : "days"}. Ask the writer to restore it, or choose an active Work from work list.`;
    }
    case "work_unavailable":
      return `${refusal.handle ? `Work ${refusal.handle}` : "That Work"} is no longer available. Use work list to find an active Work.`;
    case "current_work_unavailable":
      return "The current Work is no longer available. Ask the writer to continue in an active chat.";
    case "no_work_missing":
      return "No Work is missing for this project.";
    case "work_read_only":
      return "You can't change Works with read permission. You can still use work list and work show.";
    case "chat_unavailable":
      return "This chat is no longer available. Ask the writer to continue in an active chat.";
    case "thread_missing":
      return `Thread not found: ${refusal.id}`;
    case "undo_gone":
      return refusal.purged
        ? `Can't ${refusal.command}: what that change touched is gone.`
        : `Can't ${refusal.command}: something changed it after that change, or it is gone.`;
    case "undo_insufficient":
      return `Only ${refusal.available} ${refusal.available === 1 ? "edit" : "edits"} to undo in ${refusal.path}; requested ${refusal.requested}. Nothing was changed.`;
    case "tree_source_missing":
      return "That path names no source.";
    case "copy_source_unavailable":
      return `${modelAddress(refusal.path)} (${refusal.inTrash ? "in Trash" : "not found"})`;
    case "nothing_copied":
      return `Nothing copied: ${refusal.source}.`;
    case "nothing_moved_or_copied":
      return `Nothing moved or copied: ${refusal.sources.join("; ")}`;
    case "document_id_missing":
      return refusal.path === undefined
        ? "Document id missing."
        : `Document id missing for ${refusal.path}`;
    case "destination_fragment":
      return `${refusal.command} does not accept a #fragment in path`;
    case "binary_as_text":
      return refusal.action === "read"
        ? "The file is binary, so it can't be read as text."
        : "The file is binary, so it can't be edited as text.";
    case "binary_blocks":
      return "The file is binary, so its blocks can't be copied.";
    case "binary_copy_selection":
      return refusal.field === "#fragment"
        ? "A binary file is copied whole; drop the #fragment from from.path."
        : "A binary file is copied whole; drop from.in.";
    case "file_unreadable":
      return "The file can't be read.";
    case "binary_edits":
      return `${refusal.name} isn't text, so it has no edits.`;
    case "binary_rejected":
      return `${refusal.name} was refused: ${refusal.reason}`;
    case "reference_unavailable":
      return "Referenced document is no longer available at this URI.";
    case "grep_invalid":
      return `Invalid ${refusal.field}: ${refusal.reason}`;
    case "undo_closed": {
      const { why } = refusal;
      if (why === "chat_frozen") {
        return "The change stayed because undo would write into a chat in Trash. Restore the chat before undoing the change.";
      }
      if (why === "work_deleted") {
        return "The change stayed because undo would write into a deleted Work. Restore the Work before undoing the change.";
      }
      if (why === "work_archived") {
        return "The change stayed because undo would write into an archived Work. Unarchive the Work before undoing the change.";
      }
      return "The change stayed because undo would write into a closed owner. Reopen the Work or chat before undoing the change.";
    }
  }
}

export function goneMessage(path: string, gone: Gone): string {
  if (gone.why === "deleted") {
    const by = gone.by === "you" ? "you" : removerName(gone.by ?? null);
    return `${modelAddress(path)} is in Trash${by ? `: deleted by ${by}` : ""}.`;
  }
  if (gone.why === "purged")
    return `${modelAddress(path)} was emptied from Trash and is gone for good.`;
  return `${modelAddress(path)} names something in the other version of the tree, not this one.`;
}

export function wrongKindMessage(
  uri: string,
  node: NonNullable<Reached["node"]>,
  tool: "read" | "ls",
): string | null {
  if (node.kind === "folder" && tool === "read")
    return `${modelAddress(uri)} is a folder with ${node.entries} ${node.entries === 1 ? "entry" : "entries"}.`;
  if (node.kind !== "folder" && tool === "ls")
    return `${modelAddress(uri)} is a ${node.kind === "file" ? "file" : "document"}, not a folder.`;
  return null;
}
