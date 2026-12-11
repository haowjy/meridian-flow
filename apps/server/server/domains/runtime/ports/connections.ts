import type {
  McpBakedConnection,
  McpCallResult,
  McpDescribeResult,
  McpRunResult,
  McpScriptCall,
} from "@meridian/contracts/mcp";
import type { ToolWrongCallKind } from "@meridian/contracts/observability";
import type { JsonObject, Thread } from "@meridian/contracts/threads";

export interface ConnectionBake {
  bakedConnections: McpBakedConnection[];
  catalogue: string | null;
}

export interface ConnectionToolCaller {
  threadId: string;
  turnId: string;
  modelResponseId: string;
  toolCallId: string;
  signal: AbortSignal;
  connections: readonly McpBakedConnection[];
}

export interface ScriptLimitsPort {
  wallMs: number;
  maxValueBytes: number;
}

export interface ConnectionsPort {
  scriptLimits: ScriptLimitsPort;
  bake(thread: Thread): Promise<ConnectionBake>;
  catalogue?(connections: readonly McpBakedConnection[]): Promise<string | null>;
  current(thread: Thread): Promise<McpBakedConnection[]>;
  saved(thread: Thread, baked: readonly McpBakedConnection[]): void;
  ownNameRefusal(connections: readonly McpBakedConnection[], name: string): Promise<string | null>;
  callsRan: string;
  recordedCalls(
    threadId: string,
    turnIds: readonly string[],
    held: readonly McpBakedConnection[],
  ): Promise<{ turnId: string; toolCallId: string; line: string }[]>;
  call(
    caller: ConnectionToolCaller,
    input: { id: string; arguments: JsonObject; heldDeferred: readonly string[] },
  ): Promise<{ result: McpCallResult; isError: boolean }>;
  run(
    caller: ConnectionToolCaller,
    input: {
      code: string;
      emit(event: {
        sequence: number;
        id: string;
        arguments: JsonObject;
        call?: McpScriptCall;
      }): void;
      wrongCall(kind: ToolWrongCallKind, attempted: { name: string; arguments: JsonObject }): void;
    },
  ): Promise<{ result: McpRunResult; isError: boolean }>;
  describe(
    caller: ConnectionToolCaller,
    input: { names: string[]; heldDeferred: readonly string[] },
  ): Promise<{ result: McpDescribeResult; isError: boolean }>;
}
