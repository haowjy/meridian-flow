import type {
  DocumentVersion,
  FrontierLookup,
  ReadToolInput,
  WriteOutcome,
} from "@meridian/agent-edit/integration";
import { formatDocumentFile } from "@meridian/agent-edit/integration";
import type { FileGrant } from "../../domains/file-policy/index.js";
import type { ToolHandlerContext } from "../../domains/runtime/index.js";
import type { ResolvedDocumentAddress, ToolWiringDeps } from "./tool-context.js";

export type ReadSelection = Pick<ReadToolInput, "in" | "around" | "before">;

export async function readDocument(
  deps: Pick<ToolWiringDeps, "documentSync">,
  grant: FileGrant,
  address: ResolvedDocumentAddress,
  options: {
    selection?: ReadSelection;
    format?: ReadToolInput["format"];
    version?: DocumentVersion;
    hostRead?: "nodes" | "text";
    recordingFrontier?: FrontierLookup;
    planningFrontier?: FrontierLookup;
  },
  ctx: Pick<ToolHandlerContext, "threadId" | "turnId" | "responseIdentity" | "toolCallId">,
): Promise<WriteOutcome> {
  return deps.documentSync.agentEdit().read(
    {
      ...options.selection,
      ...(options.format ? { format: options.format } : {}),
      path: formatDocumentFile(address),
      documentId: address.documentId,
    },
    {
      threadId: ctx.threadId,
      turnId: ctx.turnId,
      grant,
      ...(options.version === "live" ? { liveVersion: true } : {}),
      ...(options.hostRead ? { hostRead: options.hostRead } : {}),
      ...(options.recordingFrontier || options.planningFrontier
        ? {
            frontiers: { recording: options.recordingFrontier, planning: options.planningFrontier },
          }
        : {}),
      ...(ctx.toolCallId ? { tool_use_id: ctx.toolCallId } : {}),
    },
  );
}
