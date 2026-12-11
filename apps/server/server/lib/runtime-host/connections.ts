import type { UserId } from "@meridian/contracts";
import type { McpBakedConnection } from "@meridian/contracts/mcp";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { Thread } from "@meridian/contracts/threads";
import type { McpClient } from "@meridian-flow/runtime/mcp";
import type { ScriptRunner } from "@meridian-flow/runtime/script";
import {
  CALLS_RAN,
  type CallStore,
  type ConnectionStore,
  createConnectionBake,
  createConnectionTools,
  createScriptRuns,
  type McpConnections,
  SCRIPT_LIMITS,
} from "../../domains/mcp/index.js";
import {
  type EventSink,
  emitEvent,
  unknownToEventPayload,
} from "../../domains/observability/index.js";
import type { ConnectionsPort } from "../../domains/runtime/index.js";
import { chatMediaPrefix, type ObjectStorePort } from "../../domains/storage/index.js";
import {
  bakeIdInEffect,
  loadLocalActivePath,
  readHeldSurface,
  type ThreadRepositories,
} from "../../domains/threads/index.js";

export function createConnections(deps: {
  service: Pick<McpConnections, "resolve" | "checks" | "serverFor">;
  store: Pick<ConnectionStore, "find" | "findPin" | "listLivePins">;
  calls: CallStore;
  client: McpClient;
  runner: ScriptRunner;
  objectStore: Pick<ObjectStorePort, "put" | "get">;
  repos: Pick<ThreadRepositories, "threads" | "turns" | "promptBakes">;
  eventSink: EventSink;
  observeReply?: Parameters<typeof createConnectionTools>[0]["observeReply"];
}): ConnectionsPort {
  const baker = createConnectionBake(deps);
  const tools = createConnectionTools({
    warn: (what, cause) =>
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "mcp.call",
        name: "McpCallAfterAnswerFailed",
        payload: { what, ...unknownToEventPayload(cause) },
      }),
    observeReply: deps.observeReply,
    store: deps.store,
    calls: deps.calls,
    client: deps.client,
    service: deps.service,
    replies: {
      async put(threadId, name, bytes, mimeType) {
        const key = `${chatMediaPrefix(threadId)}mcp/${name}`;
        const stored = await deps.objectStore.put(key, bytes, mimeType);
        if (!stored.ok) throw new Error(`A connection reply was not stored: ${stored.error.code}`);
        return { key };
      },
      async get(key) {
        const stored = await deps.objectStore.get(key);
        if (!stored.ok) throw new Error(`A connection reply was not read: ${stored.error.code}`);
        return stored.value.bytes;
      },
    },
  });

  const scripts = createScriptRuns({ runner: deps.runner, tools });

  async function inherited(thread: Thread): Promise<McpBakedConnection[]> {
    if (!thread.parentThreadId) return [];
    const parent = await deps.repos.threads.findByIdIncludingDeleted(thread.parentThreadId);
    return parent ? ((await readHeldSurface(deps.repos, parent))?.connections ?? []) : [];
  }

  async function threadOf(threadId: string) {
    const thread = await deps.repos.threads.findById(threadId as never);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    return thread;
  }

  return {
    scriptLimits: SCRIPT_LIMITS,

    async bake(thread) {
      if (!thread.parentThreadId) return baker.forWriter(thread.userId as UserId, thread.projectId);
      return baker.fromHeld(await inherited(thread));
    },

    current(thread) {
      return thread.parentThreadId
        ? inherited(thread)
        : baker.current(thread.userId as UserId, thread.projectId);
    },

    saved(thread, baked) {
      void baker.saved(thread.userId as UserId, baked).catch((cause) =>
        emitEvent(deps.eventSink, {
          level: "warn",
          source: "mcp.connection-check",
          name: "McpConnectionCheckFailed",
          correlation: { threadId: thread.id },
          payload: unknownToEventPayload(cause),
        }),
      );
    },

    async ownNameRefusal(connections, name) {
      for (const held of connections) {
        const pin = await deps.store.findPin(held.pinId);
        for (const tool of pin?.pin.tools ?? []) {
          const own = [
            tool.name,
            ...["_", "__", "-", "."].map((join) => `${held.name}${join}${tool.name}`),
          ];
          if (own.includes(name))
            return `${name} is not a tool of its own: it is the tool ${tool.name} of the ${held.name} connection, called through mcp_call as "${held.name}/${tool.name}".`;
        }
      }
      return null;
    },

    callsRan: CALLS_RAN,

    async recordedCalls(threadId, turnIds, held) {
      return tools.recordedCalls(threadId, turnIds, held);
    },

    async call(caller, input) {
      const thread = await threadOf(caller.threadId);
      return tools.mcpCall({
        thread: { id: thread.id, userId: thread.userId as UserId },
        heldConnections: caller.connections,
        id: input.id,
        heldDeferred: input.heldDeferred,
        arguments: input.arguments,
        signal: caller.signal,
        origin: {
          turnId: caller.turnId,
          modelResponseId: caller.modelResponseId,
          toolCallId: caller.toolCallId,
          sequence: 0,
        },
      });
    },

    async run(caller, input) {
      const thread = await threadOf(caller.threadId);
      return scripts.run({
        thread: { id: thread.id, userId: thread.userId as UserId },
        heldConnections: caller.connections,
        code: input.code,
        signal: caller.signal,
        origin: {
          turnId: caller.turnId,
          modelResponseId: caller.modelResponseId,
          toolCallId: caller.toolCallId,
        },
        emit: input.emit,
        wrongCall: input.wrongCall,
      });
    },

    async describe(caller, input) {
      const startedAt = Date.now();
      const [described, thread] = await Promise.all([
        tools.describe({
          heldConnections: caller.connections,
          names: input.names,
          heldDeferred: input.heldDeferred,
        }),
        threadOf(caller.threadId),
      ]);
      const turns = await loadLocalActivePath(
        deps.repos.turns,
        caller.threadId as ThreadId,
        thread.activeLeafTurnId ?? null,
      );
      const bakeId = bakeIdInEffect(thread, turns);
      if (bakeId && bakeId !== thread.initialPromptBakeId)
        emitEvent(deps.eventSink, {
          level: "info",
          source: "mcp.describe",
          sensitivity: "safe",
          name: "McpDescribeAfterCompaction",
          correlation: { threadId: thread.id, turnId: caller.turnId },
          payload: {
            responseId: caller.modelResponseId,
            names: input.names.length,
            ms: Date.now() - startedAt,
          },
        });
      return described;
    },
  };
}
