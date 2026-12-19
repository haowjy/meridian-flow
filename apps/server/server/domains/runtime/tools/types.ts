import type { ResponseAuthorship } from "@meridian/contracts";
import type {
  ModelEditKey,
  ModelEditOutcome,
  ModelEditToolResult,
} from "@meridian/contracts/drafts";
import type {
  McpBakedConnection,
  McpConnectionGrant,
  McpScriptCall,
} from "@meridian/contracts/mcp";
import type { ToolWrongCallKind } from "@meridian/contracts/observability";
import type { DocumentId, ThreadId, TurnId } from "@meridian/contracts/runtime";
import type {
  ModelThreadReportResult,
  ReturnResultCapture,
  ReturnResultOutcome,
  SpawnResult,
} from "@meridian/contracts/spawn";
import type {
  JsonObject,
  JsonValue,
  QuestionAskPayload,
  ThreadWorkBinding,
  ToolContentPart,
} from "@meridian/contracts/threads";
import type { GenerateResult, ModelInfo, Tool } from "@meridian-flow/runtime/gateway";
import type { z } from "zod";
import type { ResultEvidence } from "../../../shared/model-evidence.js";
import type { InstructionTarget } from "../../../shared/space-instructions.js";
import type { AskRequestOutcome } from "../asks/ask-service.js";
import type { FrontierLookups } from "../ports/document-evidence.js";
import type { DocumentTextPolicy } from "./document-text.js";
import type { InvalidArgumentsResult } from "./invalid-arguments.js";
import type { SpawnToolArgs, ThreadMessageArgs, ThreadReportArgs } from "./spawn-tools.js";

export interface ToolCallInput {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  argumentsParseError?: { raw: string; message: string };
}

export type ToolModelRoute = Pick<GenerateResult, "model" | "provider">;

export interface ResolvedToolSurface {
  builtins: ReadonlyMap<string, Tool>;
  deferred: ReadonlySet<string>;
  connections: {
    grant: McpConnectionGrant;
    triples: readonly McpBakedConnection[];
  };
}

export interface ToolExecutionContext {
  threadId: ThreadId;
  turnId: TurnId;
  responseIdentity?: ResponseAuthorship;
  workBinding?: ThreadWorkBinding;
  commandOwner?: Pick<ModelEditKey, "accountId" | "projectId">;
  agentSlug: string | null;
  authorLabel?: string | null;
  signal?: AbortSignal;
  emitOutputDelta?: (
    toolCallId: string,
    chunk: { stream: "stdout" | "stderr"; text: string },
  ) => void;
  emitConnectionCall?: (
    toolCallId: string,
    event: {
      sequence: number;
      id: string;
      arguments: JsonObject;
      call?: McpScriptCall;
    },
  ) => void;
  spawn?: SpawnToolHandlerContext["spawn"];
  threadMessage?: ThreadMessageToolHandlerContext["threadMessage"];
  threadReport?: ThreadReportToolHandlerContext["threadReport"];
  returnResult?: ReturnResultToolHandlerContext["returnResult"];
  request?: RequestToolHandlerContext["request"];
  frontiers?: FrontierLookups;
  shownNames?: () => Promise<Uint8Array[]>;
  folderInstructions?: {
    load(targets: readonly InstructionTarget[]): Promise<{
      section?: string;
      seenIds: readonly DocumentId[];
    }>;
  };
  writeTargetApplies?: "immediate" | "next_reply";
  // Set by the in-run loop: a write-target change ends this turn and the run carries on in a
  // successor turn on the new target, so tool text must not say "from the next reply".
  continuesInRun?: boolean;
  model?: ModelInfo;
  modelRoute?: ToolModelRoute;
  held?: ResolvedToolSurface;
}

export interface ToolExecutionResult {
  toolCallId: string;
  content: ToolContentPart[];
  isError?: boolean;
  metadata?: JsonObject;
  returnResult?: ReturnResultOutcome;
  result: JsonValue;
  evidence?: ResultEvidence;
  folderInstructions?: string;
  blockId?: string;
}

export type { ResultEvidence };

export interface ToolExecutor {
  executeTool(call: ToolCallInput, ctx: ToolExecutionContext): Promise<ToolExecutionResult>;
  getDefinitions?(): Tool[];
}

export interface ToolHandlerContext {
  signal: AbortSignal;
  toolCallId?: string;
  threadId: string;
  turnId: string;
  responseIdentity?: ResponseAuthorship;
  workBinding?: ThreadWorkBinding;
  agentSlug: string | null;
  authorLabel?: string | null;
  emitOutputDelta?: (chunk: { stream: "stdout" | "stderr"; text: string }) => void;
  emitConnectionCall?: (event: {
    sequence: number;
    id: string;
    arguments: JsonObject;
    call?: McpScriptCall;
  }) => void;
  frontiers?: FrontierLookups;
  shownNames?: () => Promise<Uint8Array[]>;
  writeTargetApplies?: "immediate" | "next_reply";
  // Set by the in-run loop: a write-target change ends this turn and the run carries on in a
  // successor turn on the new target, so tool text must not say "from the next reply".
  continuesInRun?: boolean;
  model?: ModelInfo;
  modelEdit?: ModelEditContext;
  held?: ResolvedToolSurface;
  reportWrongCall?: (kind: ToolWrongCallKind, attempted?: WrongCallAttempt) => void;
}

/** A call a script made inside a tool, such as `notes/search` inside `mcp_run`. */
export interface WrongCallAttempt {
  name: string;
  arguments: JsonObject;
}

export interface ModelEditContext {
  key: ModelEditKey;
  render(raw: unknown): { toolResult: ModelEditToolResult; evidence?: ResultEvidence };
}

export interface SpawnToolHandlerContext extends ToolHandlerContext {
  spawn(input: SpawnToolArgs): Promise<SpawnResult | InvalidArgumentsResult>;
}

export interface ThreadMessageToolHandlerContext extends ToolHandlerContext {
  threadMessage(input: ThreadMessageArgs): Promise<SpawnResult | InvalidArgumentsResult>;
}
export interface ThreadReportToolHandlerContext extends ToolHandlerContext {
  threadReport(input: ThreadReportArgs): Promise<ModelThreadReportResult>;
}

export interface ReturnResultToolHandlerContext extends ToolHandlerContext {
  returnResult(capture: ReturnResultCapture): Promise<ReturnResultOutcome>;
}

export interface RequestToolHandlerContext extends ToolHandlerContext {
  request(payload: QuestionAskPayload): Promise<AskRequestOutcome>;
}

export type ToolHandler<TContext extends ToolHandlerContext = ToolHandlerContext> = (
  input: unknown,
  context: TContext,
) => Promise<unknown>;

export interface ToolMcpOverride {
  /** Whether MCP can expose this tool (the chat's policy still decides). */
  offered: boolean;
  /** `true` emits `readOnlyHint: true` and uses the read path; a predicate uses the read path only. */
  readOnly?: true | ((args: JsonObject) => boolean);
  /** Append to or replace the tool description on MCP surfaces. */
  description?: { append: string } | { replace: string };
  /** Connected-app MCP only: stripped from the input schema and injected on every call. */
  connectedAppFixedArgs?: JsonObject;
  /** Connected-app MCP only: arguments naming a chat, which also accept a chat ID across Spaces (`ashen-vale/c3`). */
  chatRefArgs?: readonly string[];
}

export interface ToolRegistration {
  documentText?: DocumentTextPolicy;
  historySummary?: (input: JsonObject, result: JsonValue) => string | undefined;
  source: "core" | "spawn" | "skill" | "mcp";
  definition: Tool;
  /** Optional per-writer tool definition override (return null to hide the tool for this writer). */
  definitionForUser?: (userId: string) => Promise<Tool | null> | Tool | null;
  mcp?: ToolMcpOverride;
  input: z.ZodType;
  advertise?: boolean;
  execution:
    | {
        type: "server";
        handler:
          | ToolHandler
          | ToolHandler<SpawnToolHandlerContext>
          | ToolHandler<ThreadMessageToolHandlerContext>
          | ToolHandler<ThreadReportToolHandlerContext>
          | ToolHandler<ReturnResultToolHandlerContext>
          | ToolHandler<RequestToolHandlerContext>;
      }
    | { type: "client" };
  timeoutMs?: number;
  sequential?: boolean;
  documentCommand?: true;
  capability?: "spawn" | "thread_message" | "thread_report" | "return_result" | "request";
  formatExecutionError?: (error: ToolExecutionError) => unknown;
  renderResult?: (result: JsonValue, input: JsonObject) => ToolContentPart[];
}

export interface ModelEditHandlerResult {
  modelEdit: ModelEditOutcome;
  evidence?: ResultEvidence;
}

export interface ToolExecutionError {
  kind: "arguments_parse" | "timeout" | "abort" | "exception";
  message: string;
  arguments: unknown;
}

export interface ToolRegistry {
  register(registration: ToolRegistration): void;
  getDefinitions(): Tool[];
  getRegistration(name: string): ToolRegistration | undefined;
}
