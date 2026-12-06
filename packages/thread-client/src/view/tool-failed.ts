import { isToolNotRunResult, isToolStoppedResult } from "@meridian/contracts/protocol";
import { isNotesStepHeldResult } from "@meridian/contracts/threads";
import type { ToolView } from "./group-delivery-segments";
import { threadMessageRow } from "./thread-message-result";
import {
  bashFailed,
  documentToolFailed,
  documentToolReturned,
  mcpCallFailed,
  mcpRunFailed,
  webFetchFailed,
  webSearchFailed,
} from "./tool-command";

export function toolFailed(tool: ToolView): boolean {
  if (tool.status !== "complete") return false;
  if (
    isNotesStepHeldResult(tool.result) ||
    isToolNotRunResult(tool.result) ||
    isToolStoppedResult(tool.result)
  ) {
    return false;
  }
  if (documentToolReturned(tool)) return false;
  switch (tool.toolName) {
    case "mcp_call":
      return mcpCallFailed(tool);
    case "mcp_run":
      return mcpRunFailed(tool);
    case "web_search":
      return webSearchFailed(tool);
    case "web_fetch":
      return webFetchFailed(tool);
    case "bash":
      return bashFailed(tool);
    case "thread_message":
      return threadMessageRow(tool)?.kind === "failed";
    default:
      return documentToolFailed(tool);
  }
}
