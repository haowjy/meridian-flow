import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import { CONTEXT_URI_SCHEMES, contextRootUri, modelAddress } from "@meridian/contracts/context-uri";
import type { ContextError } from "@meridian/contracts/protocol";
import type { FileAccessDenied } from "../../domains/file-policy/index.js";
import { SKILLS_URI_ROOT } from "../../domains/runtime/index.js";

type Refusal =
  | { kind: "context"; error: ContextError; missingFolderAt?: string }
  | {
      kind: "file_access";
      reason: Exclude<FileAccessDenied["reason"], "not_found">;
      facts: FileAccessDenied["facts"];
    }
  | { kind: "work_lookup"; message: string }
  | { kind: "work_archived"; handle: string }
  | { kind: "work_deleted"; handle?: string }
  | { kind: "work_unavailable"; handle?: string }
  | { kind: "work_read_only" }
  | { kind: "chat_unavailable" }
  | { kind: "undo_closed"; why: ClosedOwnerWhy | undefined };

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
      return `This operation conflicts with another change at ${path}. Use ls to check what's there now.`;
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
    case "work_deleted":
      return `${refusal.handle ? `Work ${refusal.handle}` : "That Work"} was deleted. Ask the writer to restore it, or choose an active Work.`;
    case "work_unavailable":
      return `${refusal.handle ? `Work ${refusal.handle}` : "The current Work"} is no longer available. Use work list to find an active Work.`;
    case "work_read_only":
      return "You can't change Works with read permission. You can still use work list and work show.";
    case "chat_unavailable":
      return "This chat or its Work is no longer available. Ask the writer to continue in an active chat.";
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
