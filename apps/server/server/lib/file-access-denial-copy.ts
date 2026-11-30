import {
  type DocumentCommandName,
  modelResult,
  removedFile,
} from "@meridian/agent-edit/integration";
import type { DocumentRemovalRecord, FileAccessDenial } from "@meridian/contracts/protocol";
import type { FileAccessDenied } from "../domains/file-policy/index.js";
import type { WriteToolErrorOutput } from "./model-tools/tool-context.js";

export type PermissionDenial = FileAccessDenied & {
  reason: Exclude<FileAccessDenial, "not_found">;
};

export function isPermissionDenial(denial: FileAccessDenied): denial is PermissionDenial {
  return denial.reason !== "not_found";
}

const UPLOADS_READ_ONLY_MESSAGE = "Files in uploads:// are read-only, so this change wasn't made.";

const AI_ACCESS_DENIED_MESSAGE =
  "This place is set to deny AI changes, so this change wasn't made. You can read it.";

const AGENT_READ_ONLY_MESSAGE = "Your permission is read, so you can change only scratch://.";

const AGENT_READ_ONLY_OTHER_SCRATCH_MESSAGE =
  "Your permission is read, so you can change only this chat's scratch://, not another Work's.";

export function removedFileResult(
  command: DocumentCommandName,
  removal: DocumentRemovalRecord,
  path?: string,
): WriteToolErrorOutput {
  const { status, message } = removedFile(removal);
  return {
    isError: true,
    output: modelResult({ command, status, payload: { ...(path ? { path } : {}), message } }),
  };
}

export function permissionDeniedMessage(denial: PermissionDenial): string {
  switch (denial.reason) {
    case "uploads_read_only":
      return UPLOADS_READ_ONLY_MESSAGE;
    case "ai_access_denied":
      return AI_ACCESS_DENIED_MESSAGE;
    case "agent_read_only":
      return denial.facts?.scheme === "scratch"
        ? AGENT_READ_ONLY_OTHER_SCRATCH_MESSAGE
        : AGENT_READ_ONLY_MESSAGE;
  }
}
