import {
  DOCUMENT_MUTATION_TOOLS,
  type SaveOutcome,
  saveOutcomeSchema,
} from "@meridian/contracts/agents";
import { CLOSED_OWNER_WHYS, type ClosedOwnerWhy } from "@meridian/contracts/commands";
import type { McpCallResult, McpDescribeResult, McpRunResult } from "@meridian/contracts/mcp";
import {
  isDoneWriteStatus,
  isToolNotRunResult,
  isToolStoppedResult,
  type JsonValue,
} from "@meridian/contracts/protocol";
import type {
  BashResult,
  BashTaskToolResult,
  WebFetchResult,
  WebSearchResult,
} from "@meridian/contracts/threads";
import { parseWorkReceipt, type WorkReceipt } from "@meridian/contracts/works";
import { jsonrepair } from "jsonrepair";
import type { ToolView } from "./group-delivery-segments";

export type ToolCommand =
  | "read"
  | "skim"
  | "create"
  | "copy"
  | "move"
  | "restore"
  | "delete"
  | "edit"
  | "undo"
  | "grep"
  | "list"
  | "skill"
  | "work-read"
  | "work-create"
  | "work-update"
  | "work-delete"
  | "work-switch"
  | "save-agents"
  | "mcp-describe"
  | "mcp-call"
  | "mcp-run"
  | "web-search"
  | "web-fetch"
  | "bash"
  | "bash-task"
  | "unknown";

const DOCUMENT_WRITE_TOOLS = new Set<string>(DOCUMENT_MUTATION_TOOLS);

export function isDocumentWriteTool(toolName: string): boolean {
  return DOCUMENT_WRITE_TOOLS.has(toolName);
}

export function toolCommand(tool: ToolView): ToolCommand {
  switch (tool.toolName) {
    case "read":
      return stringInput(toolInputObject(tool), "format") === "outline" ? "skim" : "read";
    case "write":
      return writeCommand(tool);
    case "edit":
      return editCommand(toolInputObject(tool));
    case "move":
      return moveCommand(tool);
    case "delete":
      return "delete";
    case "undo":
      return "undo";
    case "grep":
      return "grep";
    case "ls":
      return "list";
    case "skill":
      return "skill";
    case "work":
      return workToolCommand(tool);
    case "save_agents":
      return "save-agents";
    case "mcp_describe":
      return "mcp-describe";
    case "mcp_call":
      return "mcp-call";
    case "mcp_run":
      return "mcp-run";
    case "web_search":
      return "web-search";
    case "web_fetch":
      return "web-fetch";
    case "bash":
      return "bash";
    case "bash_task":
      return "bash-task";
    default:
      return "unknown";
  }
}

export type { WorkReceipt } from "@meridian/contracts/works";

export function workReceipt(tool: ToolView): WorkReceipt | null {
  return parseWorkReceipt(tool.metadata?.workReceipt);
}

export function agentsSaved(tool: ToolView): SaveOutcome[] {
  const outcomes = tool.metadata?.agentsSaved;
  if (!Array.isArray(outcomes)) return [];
  return outcomes.flatMap((outcome) => {
    const parsed = saveOutcomeSchema.safeParse(outcome);
    return parsed.success ? [parsed.data] : [];
  });
}

export type McpCallView = {
  connection: string | null;
  tool: string | null;
  arguments: Record<string, JsonValue> | null;
  result: McpCallResult | null;
};

export function mcpCallFailed(tool: ToolView): boolean {
  if (tool.isError) return true;
  const outcome = mcpCallResult(tool.result)?.outcome;
  return outcome !== undefined && outcome !== "answered";
}

export function mcpCall(tool: ToolView): McpCallView {
  const result = mcpCallResult(tool.result);
  const input = toolInputObject(tool);
  const [connection, name] = splitMcpToolId(stringInput(input, "tool"));
  const sent = input.arguments;
  return {
    connection: result?.connection ?? connection,
    tool: result?.tool ?? name,
    arguments:
      (result?.arguments as Record<string, JsonValue> | undefined) ??
      (sent && typeof sent === "object" && !Array.isArray(sent) ? sent : null),
    result,
  };
}

export type McpRunView = {
  code: string | null;
  result: McpRunResult | null;
  calls: ToolView[];
};

export function mcpRunFailed(tool: ToolView): boolean {
  if (tool.isError) return true;
  const result = mcpRunResult(tool.result);
  return result !== null && result.ended !== "returned";
}

export function mcpRun(tool: ToolView): McpRunView {
  const result = mcpRunResult(tool.result);
  const code = toolInputObject(tool).code;
  const entries: {
    sequence: number;
    id: string;
    arguments: JsonValue;
    call: McpCallResult | null;
  }[] = result
    ? result.calls.map((call) => ({
        sequence: call.sequence,
        id: call.id,
        arguments: call.arguments,
        call,
      }))
    : (tool.connectionCalls ?? []).flatMap((live) => {
        const entry = live as {
          sequence?: number;
          id?: string;
          arguments?: JsonValue;
          call?: McpCallResult;
        };
        return typeof entry.sequence === "number" && typeof entry.id === "string"
          ? [
              {
                sequence: entry.sequence,
                id: entry.id,
                arguments: entry.arguments ?? {},
                call: entry.call ?? null,
              },
            ]
          : [];
      });
  return {
    code: typeof code === "string" ? code : null,
    result,
    calls: entries.map((entry) => ({
      toolCallId: `${tool.toolCallId}#${entry.sequence}`,
      toolName: "mcp_call",
      input: { tool: entry.id, arguments: entry.arguments },
      result: entry.call as unknown as JsonValue | null,
      status: entry.call ? "complete" : "partial",
      isError: entry.call ? entry.call.outcome !== "answered" : false,
      message: null,
      streamedOutput: null,
      connectionCalls: null,
      metadata: null,
      resultBlockId: null,
      keyBlock: tool.keyBlock,
    })),
  };
}

function mcpRunResult(value: JsonValue | null): McpRunResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return typeof value.ended === "string" && Array.isArray(value.calls)
    ? (value as unknown as McpRunResult)
    : null;
}

function mcpCallResult(value: JsonValue | null): McpCallResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return typeof value.outcome === "string" && typeof value.id === "string"
    ? (value as unknown as McpCallResult)
    : null;
}

function splitMcpToolId(id: string | undefined): [string | null, string | null] {
  if (!id) return [null, null];
  const at = id.indexOf("/");
  return at < 0 ? [id, null] : [id.slice(0, at), id.slice(at + 1) || null];
}

export function mcpDescribed(tool: ToolView): {
  connection: string | null;
  tool: string | null;
  kind: "tool" | "connection" | "unknown" | null;
}[] {
  const result = tool.result as McpDescribeResult | null;
  if (result && typeof result === "object" && Array.isArray(result.items))
    return result.items.map((item) => ({
      connection: item.connection,
      tool: item.tool,
      kind: item.kind,
    }));
  const asked = toolInputObject(tool).tools;
  if (!Array.isArray(asked)) return [];
  return asked.flatMap((id) => {
    if (typeof id !== "string") return [];
    const [connection, name] = splitMcpToolId(id);
    return [{ connection, tool: name, kind: null }];
  });
}

function workToolCommand(tool: ToolView): ToolCommand {
  const command = workReceipt(tool)?.operation ?? stringInput(toolInputObject(tool), "command");
  switch (command) {
    case "list":
    case "show":
      return "work-read";
    case "switch":
      return "work-switch";
    case "create":
      return "work-create";
    case "update":
      return "work-update";
    case "delete":
      return "work-delete";
    default:
      return "unknown";
  }
}

function writeCommand(tool: ToolView): ToolCommand {
  const input = toolInputObject(tool);
  const command = stringInput(input, "command");
  switch (command) {
    case "create":
      return settledWriteCommand(tool);
    case "copy":
      return "copy";
    case "move":
      return "move";
    case "restore":
      return "restore";
    case "delete":
      return "delete";
    case "insert":
    case "replace":
      return sourcePath(input) ? "copy" : "edit";
    case "remove":
      return "edit";
    case "undo":
    case "revert":
      return "undo";
    default:
      return command ? "unknown" : settledWriteCommand(tool);
  }
}

function settledWriteCommand(tool: ToolView): ToolCommand {
  if (
    tool.status !== "complete" ||
    documentToolFailed(tool) ||
    isToolNotRunResult(tool.result) ||
    isToolStoppedResult(tool.result)
  ) {
    return "create";
  }
  return isCreatedWriteResult(tool.result) ? "create" : "edit";
}

function isCreatedWriteResult(result: JsonValue | null): boolean {
  return Boolean(
    result && typeof result === "object" && !Array.isArray(result) && result.created === true,
  );
}

function editCommand(input: Record<string, JsonValue>): ToolCommand {
  const items = editInputItems(input);
  if (items.length === 1 && items[0] && sourcePathFromObject(items[0].from)) return "copy";
  if (items.length === 0 && sourcePathFromObject(input.from)) return "copy";
  return "edit";
}

function moveCommand(tool: ToolView): ToolCommand {
  if (toolInputObject(tool).copy === true) return "copy";
  if (tool.status === "complete" && isRestoredMoveResult(tool.result)) return "restore";
  return "move";
}

function isRestoredMoveResult(result: JsonValue | null): boolean {
  if (!result || typeof result !== "object" || Array.isArray(result)) return false;
  const tree = result.tree;
  if (!tree || typeof tree !== "object" || Array.isArray(tree)) return false;
  return Array.isArray(tree.restored) ? tree.restored.length > 0 : Boolean(tree.restored);
}

function editInputItems(input: Record<string, JsonValue>): Record<string, JsonValue>[] {
  let raw: JsonValue | undefined = input.edits;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw) as JsonValue;
    } catch {
      return [];
    }
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return [raw as Record<string, JsonValue>];
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is Record<string, JsonValue> =>
      Boolean(item) && typeof item === "object" && !Array.isArray(item),
  );
}

function sourcePathFromObject(from: JsonValue | undefined): string | undefined {
  if (!from || typeof from !== "object" || Array.isArray(from)) return undefined;
  const record = from as Record<string, JsonValue>;
  const direct = stringInput(record, "path");
  if (direct) return direct;
  if (
    Array.isArray(record.paths) &&
    record.paths.length === 1 &&
    typeof record.paths[0] === "string"
  ) {
    return record.paths[0].length > 0 ? record.paths[0] : undefined;
  }
  return undefined;
}

export function sourcePath(input: Record<string, JsonValue>): string | undefined {
  const from = input.from;
  if (typeof from === "string" && from.length > 0) return from;
  if (
    Array.isArray(from) &&
    from.length === 1 &&
    typeof from[0] === "string" &&
    from[0].length > 0
  ) {
    return from[0];
  }
  const fromObject = sourcePathFromObject(from);
  if (fromObject) return fromObject;
  const shimmed = stringInput(input, "source");
  if (shimmed) return shimmed;
  const items = editInputItems(input);
  if (items.length === 1 && items[0]) return sourcePathFromObject(items[0].from);
  return undefined;
}

export function documentTarget(input: Record<string, JsonValue>): string | undefined {
  return (
    stringInput(input, "path") ??
    stringInput(input, "to") ??
    stringInput(input, "file_path") ??
    stringInput(input, "destination") ??
    stringInput(input, "uri") ??
    stringInput(input, "file")
  );
}

export function submittedDocumentContent(input: Record<string, JsonValue>): string | undefined {
  const content = stringInput(input, "content");
  if (content) return content;
  const items = editInputItems(input);
  if (items.length > 0) {
    const parts = items.flatMap((item) => {
      const text = stringInput(item, "newText") ?? stringInput(item, "new_string");
      return text ? [text] : [];
    });
    if (parts.length > 0) return parts.join("\n\n");
  }
  return stringInput(input, "newText") ?? stringInput(input, "new_string");
}

export function toolInputObject(tool: ToolView): Record<string, JsonValue> {
  const raw = tool.input;
  const parsed = typeof raw === "string" ? parseToolInput(raw) : raw;
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    return parsed as Record<string, JsonValue>;
  }
  return {};
}

function parseToolInput(raw: string): JsonValue | undefined {
  try {
    return JSON.parse(raw) as JsonValue;
  } catch {
    // A stopped or still-streaming call holds truncated JSON. Repair it, then drop the last field: it may
    // be cut short, and a half-sent path would name the wrong document.
    try {
      const repaired = JSON.parse(jsonrepair(raw)) as JsonValue;
      if (!repaired || typeof repaired !== "object" || Array.isArray(repaired)) return undefined;
      return Object.fromEntries(Object.entries(repaired).slice(0, -1));
    } catch {
      return undefined;
    }
  }
}

export function stringInput(input: Record<string, JsonValue>, field: string): string | undefined {
  const value = input[field];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

type SkillFile = { skill: string; path: string };

export function skillFile(path: string): SkillFile | null {
  const match = path.trim().match(/^skills:\/\/([^/]+)\/(.+)$/);
  if (!match?.[1] || !match[2]) return null;
  return { skill: match[1], path: match[2] };
}

export function humanizeSkillSlug(slug: string): string {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export function documentToolFailed(tool: ToolView): boolean {
  if (tool.isError) return true;
  if (
    tool.status !== "complete" ||
    (!isDocumentWriteTool(tool.toolName) && tool.toolName !== "read")
  )
    return false;
  const result = tool.result;
  if (!result || typeof result !== "object" || Array.isArray(result)) return false;
  return typeof result.status === "string" && !isDoneWriteStatus(result.status);
}

export function documentToolReturned(tool: ToolView): boolean {
  if (tool.isError || tool.status !== "complete" || !isDocumentWriteTool(tool.toolName))
    return false;
  const result = tool.result;
  return (
    !!result && typeof result === "object" && !Array.isArray(result) && result.status === "returned"
  );
}

const WEB_FETCH_FAILURE_KINDS = new Set([
  "refused",
  "unsupported",
  "not_given",
  "not_found",
  "too_large",
  "unreachable",
  "bot_check",
  "no_text",
  "aborted",
  "invalid_selection",
]);

export function webSearchResult(value: JsonValue | null): WebSearchResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.kind === "found" && typeof value.query === "string" && Array.isArray(value.results)) {
    return value as unknown as WebSearchResult;
  }
  if (
    (value.kind === "unavailable" || value.kind === "credits_exhausted") &&
    typeof value.message === "string"
  ) {
    return value as unknown as WebSearchResult;
  }
  return null;
}

export function webSearchFailed(tool: ToolView): boolean {
  if (tool.isError) return true;
  const result = webSearchResult(tool.result);
  return result !== null && result.kind !== "found";
}

export function webFetchResult(value: JsonValue | null): WebFetchResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (
    value.kind === "page" &&
    typeof value.finalUrl === "string" &&
    typeof value.text === "string"
  ) {
    return value as unknown as WebFetchResult;
  }
  if (
    value.kind === "file" &&
    typeof value.finalUrl === "string" &&
    typeof value.name === "string" &&
    typeof value.mediaType === "string"
  ) {
    return value as unknown as WebFetchResult;
  }
  if (
    typeof value.kind === "string" &&
    WEB_FETCH_FAILURE_KINDS.has(value.kind) &&
    typeof value.message === "string"
  ) {
    return value as unknown as WebFetchResult;
  }
  return null;
}

export function webFetchFailed(tool: ToolView): boolean {
  if (tool.isError) return true;
  const result = webFetchResult(tool.result);
  return result !== null && result.kind !== "page" && result.kind !== "file";
}

export function bashResult(value: JsonValue | null): BashResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return typeof value.exitCode === "number" &&
    typeof value.stdout === "string" &&
    typeof value.stderr === "string" &&
    Array.isArray(value.files)
    ? (value as unknown as BashResult)
    : null;
}

/**
 * A nonzero exit without stderr is a normal shell false (`grep`, `test`, `diff`), not a failure;
 * the writer sees failure only when stderr was written or a flushed file change didn't land.
 */
export function bashFailed(tool: ToolView): boolean {
  if (tool.isError) return true;
  const result = bashResult(tool.result);
  if (!result) return false;
  if (result.task?.status === "running") return false;
  if (result.task?.status === "failed" || result.task?.status === "timed_out") return true;
  return (
    (result.exitCode !== 0 && result.stderr.trim().length > 0) ||
    result.files.some((file) => file.failed)
  );
}

export function bashTaskResult(value: JsonValue | null): BashTaskToolResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return typeof value.taskId === "string" &&
    typeof value.status === "string" &&
    typeof value.monitor === "boolean" &&
    typeof value.command === "string" &&
    typeof value.elapsedMs === "number" &&
    typeof value.silentMs === "number" &&
    typeof value.stdoutTail === "string" &&
    typeof value.stderrTail === "string" &&
    Array.isArray(value.files)
    ? (value as unknown as BashTaskToolResult)
    : null;
}

export type ReturnedWriteNotice = { why: ClosedOwnerWhy | "purged"; review: boolean };

export function returnedWriteNotice(tool: ToolView): ReturnedWriteNotice | undefined {
  if (!documentToolReturned(tool)) return undefined;
  const result = tool.result as {
    destination?: string;
    returned?: { why?: unknown; kept?: unknown };
  };
  const returned = result.returned;
  if (returned?.why === "purged") return { why: "purged", review: false };
  if (returned?.kept !== true) return undefined;
  const why = CLOSED_OWNER_WHYS.find((why) => why === returned.why);
  return why ? { why, review: result.destination === "draft" } : undefined;
}
