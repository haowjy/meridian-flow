import type { UserId } from "@meridian/contracts";
import type {
  McpBakedConnection,
  McpCallOutcome,
  McpCallResult,
  McpConnectionId,
  McpDescribedItem,
  McpDescribeResult,
  McpFailureCode,
  McpPinId,
} from "@meridian/contracts/mcp";
import type { JsonObject, StoredDocumentMediaPart } from "@meridian/contracts/threads";
import {
  type CallOutcome,
  describeTool,
  type McpClient,
  type PinnedTool,
  toContent,
} from "@meridian-flow/runtime/mcp";
import { measureImageDimensions } from "../../file-intake/index.js";
import type { CallStore, RecordedCall } from "../ports/call-store.js";
import type { ConnectionStore, PinRecord, StoredConnection } from "../ports/connection-store.js";
import { answeredStatus, callLine, capLines, cut, textOf } from "./call-list.js";
import { connectionCatalogue, toolId } from "./connection-bake.js";
import type { McpConnections } from "./connection-service.js";

export const REPLY_CHARACTER_LIMIT = 24_000;
export const CALLS_RAN = "These calls ran and are not undone.";
const CALL_TIMEOUT_MS = 60_000;

export interface ReplyStore {
  put(
    threadId: string,
    name: string,
    bytes: Uint8Array,
    mimeType: string,
  ): Promise<{ key: string }>;
  get(key: string): Promise<Uint8Array>;
}

export interface ConnectionToolsDeps {
  store: Pick<ConnectionStore, "find" | "findPin">;
  calls: CallStore;
  client: McpClient;
  service: Pick<McpConnections, "serverFor" | "checks">;
  replies: ReplyStore;
  observeReply?(threadId: string, reply: JsonObject): Promise<void>;
  warn(what: string, cause: unknown): void;
  now?: () => Date;
}

export interface ConnectionCallCache {
  pins: Map<McpPinId, Promise<PinRecord | null>>;
  connections: Map<string, Promise<StoredConnection | null>>;
}

export function createConnectionCallCache(): ConnectionCallCache {
  return { pins: new Map(), connections: new Map() };
}

export interface CallRequest {
  thread: { id: string; userId: UserId };
  heldConnections: readonly McpBakedConnection[];
  id: string;
  arguments: JsonObject;
  signal: AbortSignal;
  opened?: (recordId: string) => void;
  heldDeferred?: readonly string[];
  origin: { turnId: string; modelResponseId: string; toolCallId: string; sequence: number };
  cache?: ConnectionCallCache;
}

export type ConnectionCall =
  | {
      kind: "refused";
      code: "unknown_tool" | "connection_removed";
      connection: string | null;
      tool: string | null;
    }
  | {
      kind: "called";
      connection: string;
      tool: PinnedTool;
      recordId: string;
      outcome: CallOutcome;
    };

const splitId = (id: string): { connection: string; tool: string } | null => {
  const at = id.indexOf("/");
  return at > 0 && at < id.length - 1
    ? { connection: id.slice(0, at), tool: id.slice(at + 1) }
    : null;
};

export function outcomeOf(outcome: CallOutcome): McpCallOutcome {
  switch (outcome.kind) {
    case "answered":
      return outcome.isError ? "tool_error" : "answered";
    case "unreachable":
      return outcome.reason === "unauthorized" ? "unauthorized" : "unreachable";
    default:
      return outcome.kind;
  }
}

export function createConnectionTools(deps: ConnectionToolsDeps) {
  const now = deps.now ?? (() => new Date());

  async function callConnectionTool(request: CallRequest): Promise<ConnectionCall> {
    const parts = splitId(request.id);
    const held = request.heldConnections.find(
      (connection) => connection.name === (parts?.connection ?? request.id),
    );
    const pin = held ? await readPin(held.pinId, request.cache) : null;
    const tool = parts ? pin?.pin.tools.find((candidate) => candidate.name === parts.tool) : null;
    if (!parts || !held || !tool)
      return {
        kind: "refused",
        code: "unknown_tool",
        connection: held?.name ?? null,
        tool: null,
      };
    const stored = await readConnection(request.thread.userId, held.connectionId, request.cache);
    if (!stored || stored.row.deletedAt)
      return {
        kind: "refused",
        code: "connection_removed",
        connection: held.name,
        tool: tool.name,
      };
    const loaded = await deps.service.serverFor(stored.row);
    const startedAt = now();
    const recordId = await deps.calls.open({
      threadId: request.thread.id,
      ...request.origin,
      connectionId: held.connectionId,
      pinId: held.pinId,
      toolName: tool.name,
      arguments: request.arguments,
    });
    request.opened?.(recordId);
    const outcome: CallOutcome =
      "problem" in loaded
        ? {
            kind: "unreachable",
            reason: "unauthorized",
            message: "The saved token could not be read.",
            sent: false,
            ms: 0,
          }
        : await deps.client.call(
            loaded.server,
            { tool, arguments: request.arguments },
            { signal: request.signal, timeoutMs: CALL_TIMEOUT_MS },
          );
    // After a call answers, no later step may throw before the model receives its outcome
    const replyRef =
      outcome.kind === "answered" || outcome.kind === "rejected"
        ? await keepReply(request.thread.id, recordId, outcome.reply)
        : null;
    if ((outcome.kind === "answered" || outcome.kind === "rejected") && deps.observeReply)
      await bestEffort(
        "keep the reply addresses",
        () => deps.observeReply?.(request.thread.id, outcome.reply) ?? Promise.resolve(),
      );
    await bestEffort("complete the call record", () =>
      deps.calls.complete(recordId, {
        outcomeKind: outcomeOf(outcome),
        replyRef,
        finishedAt: now(),
      }),
    );
    await bestEffort("record the call for the connection's status", () =>
      deps.service.checks.recordCall(stored.row, { startedAt, loaded }, outcome),
    );
    return { kind: "called", connection: held.name, tool, recordId, outcome };
  }

  function readPin(pinId: McpPinId, cache?: ConnectionCallCache): Promise<PinRecord | null> {
    if (!cache) return deps.store.findPin(pinId);
    const existing = cache.pins.get(pinId);
    if (existing) return existing;
    const pending = deps.store.findPin(pinId).catch((cause) => {
      cache.pins.delete(pinId);
      throw cause;
    });
    cache.pins.set(pinId, pending);
    return pending;
  }

  function readConnection(
    userId: UserId,
    connectionId: McpConnectionId,
    cache?: ConnectionCallCache,
  ): Promise<StoredConnection | null> {
    if (!cache) return deps.store.find(userId, connectionId);
    const key = `${userId}\0${connectionId}`;
    const existing = cache.connections.get(key);
    if (existing) return existing;
    const pending = deps.store.find(userId, connectionId).catch((cause) => {
      cache.connections.delete(key);
      throw cause;
    });
    cache.connections.set(key, pending);
    return pending;
  }

  async function bestEffort(what: string, step: () => Promise<unknown>): Promise<void> {
    try {
      await step();
    } catch (cause) {
      deps.warn(what, cause);
    }
  }

  async function keepReply(
    threadId: string,
    recordId: string,
    reply: JsonObject,
  ): Promise<JsonObject> {
    const bytes = new TextEncoder().encode(JSON.stringify(reply));
    try {
      const { key } = await deps.replies.put(
        threadId,
        `${recordId}.json`,
        bytes,
        "application/json",
      );
      return { key, bytes: bytes.byteLength };
    } catch (cause) {
      deps.warn("keep the reply", cause);
      return { notKept: cause instanceof Error ? cause.message : String(cause) };
    }
  }

  async function mcpCall(
    request: CallRequest,
  ): Promise<{ result: McpCallResult; isError: boolean }> {
    const call = await callConnectionTool(request);
    return shapeCall(request, call, {
      schema: true,
      reply: (recordId, reply) => shapeReply(request.thread.id, recordId, reply),
    });
  }

  async function shapeCall(
    request: Pick<CallRequest, "id" | "arguments" | "heldConnections" | "heldDeferred">,
    call: ConnectionCall,
    how: {
      schema: boolean;
      reply: (recordId: string, reply: JsonObject) => Promise<NonNullable<McpCallResult["reply"]>>;
    },
  ): Promise<{ result: McpCallResult; isError: boolean }> {
    const base = { id: request.id, arguments: request.arguments };
    if (call.kind === "refused")
      return {
        isError: true,
        result: {
          ...base,
          connection: call.connection,
          tool: call.tool,
          outcome: call.code,
          recordId: null,
          code: `mcp_${call.code}`,
          message:
            call.code === "connection_removed"
              ? `The connection ${call.connection} was removed, so ${request.id} cannot be called.`
              : await unknownTool(request, call.connection),
        },
      };
    const { outcome, connection, tool, recordId } = call;
    const named = { ...base, connection, tool: tool.name, recordId };
    const kind = outcomeOf(outcome);
    const failure = (message: string, reply?: McpCallResult["reply"]): McpCallResult => ({
      ...named,
      outcome: kind,
      code: `mcp_${kind}` as McpFailureCode,
      message,
      ms: outcome.ms,
      ...(reply ? { reply } : {}),
    });
    const schema = how.schema ? { schema: describeTool(request.id, tool) } : {};
    switch (outcome.kind) {
      case "answered": {
        const reply = await how.reply(recordId, outcome.reply);
        return outcome.isError
          ? {
              isError: true,
              result: { ...failure("The tool reported a problem.", reply), ...schema },
            }
          : {
              isError: false,
              result: {
                ...named,
                outcome: "answered",
                ms: outcome.ms,
                reply,
              },
            };
      }
      case "rejected": {
        const message = `The server refused the request: ${outcome.message}`;
        return {
          isError: true,
          result: { ...failure(message, { text: message, cut: false }), ...schema },
        };
      }
      case "too_large":
        return {
          isError: true,
          result: failure(
            `The reply was over ${outcome.limit} bytes (${outcome.bytes} read), so it was not kept.`,
          ),
        };
      case "aborted":
        return {
          isError: true,
          result: failure(
            outcome.sent
              ? "The call was cancelled after it was sent, so it may have run."
              : "The call was cancelled before it was sent.",
          ),
        };
      case "unreachable":
        return { isError: true, result: failure(unreachableMessage(connection, outcome)) };
    }
  }

  async function shapeReply(
    threadId: string,
    recordId: string,
    reply: JsonObject,
  ): Promise<NonNullable<McpCallResult["reply"]>> {
    const parts = toContent(reply);
    const text = parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    const cut = text.length > REPLY_CHARACTER_LIMIT;
    const media: StoredDocumentMediaPart[] = [];
    let lost = 0;
    for (const part of parts) {
      if (part.type !== "media") continue;
      const index = media.length;
      const bytes = Buffer.from(part.source.data, "base64");
      let key: string;
      try {
        ({ key } = await deps.replies.put(threadId, `${recordId}-${index}`, bytes, part.mediaType));
      } catch (cause) {
        deps.warn("keep a reply picture", cause);
        lost++;
        continue;
      }
      const dimensions = part.mediaType.startsWith("image/")
        ? await measureImageDimensions(bytes)
        : null;
      media.push({
        type: "media",
        ref: { documentId: recordId, uri: `mcp-call://${recordId}/${index}` },
        mediaType: part.mediaType,
        sizeBytes: bytes.byteLength,
        name: `reply-${index + 1}`,
        chatCopy: { key },
        ...(dimensions ? { dimensions } : {}),
      });
    }
    const shown = cut
      ? `${text.slice(0, REPLY_CHARACTER_LIMIT)}\n\n[Reply cut: ${REPLY_CHARACTER_LIMIT} of ${text.length} characters shown.]`
      : text;
    return {
      text: lost
        ? `${shown}\n\n[${lost} picture${lost === 1 ? "" : "s"} in the reply could not be kept, so ${lost === 1 ? "it is" : "they are"} not shown.]`
        : shown,
      cut,
      ...(media.length ? { media } : {}),
    };
  }

  async function heldIds(
    request: Pick<CallRequest, "heldConnections" | "heldDeferred">,
  ): Promise<string[]> {
    return [...(request.heldDeferred ?? []), ...(await catalogueLines(request.heldConnections))];
  }

  async function unknownTool(
    request: Pick<CallRequest, "id" | "heldConnections" | "heldDeferred">,
    connection: string | null,
  ): Promise<string> {
    const ids = await heldIds(request);
    const near = closestId(request.id, ids);
    const guess = near ? ` Did you mean ${near}?` : "";
    if (connection) {
      const own = ids.filter((id) => id.startsWith(`${connection}/`));
      return `${JSON.stringify(request.id)} names no tool of the ${connection} connection.${guess} ${availableText(own)}`;
    }
    return `This chat holds no tool ${JSON.stringify(request.id)}.${guess} ${availableText(ids)}`;
  }

  async function catalogueLines(baked: readonly McpBakedConnection[]): Promise<string[]> {
    const pins = await Promise.all(baked.map((connection) => deps.store.findPin(connection.pinId)));
    return baked.flatMap((connection, index) =>
      (pins[index]?.pin.tools ?? []).map((tool) => toolId(connection.name, tool.name)),
    );
  }

  async function describe(request: {
    heldConnections: readonly McpBakedConnection[];
    names: readonly string[];
    heldDeferred?: readonly string[];
  }): Promise<{ result: McpDescribeResult; isError: boolean }> {
    const items: McpDescribedItem[] = [];
    const texts: string[] = [];
    let available: string | undefined;
    for (const name of request.names) {
      const parts = splitId(name);
      const held = request.heldConnections.find(
        (connection) => connection.name === (parts ? parts.connection : name),
      );
      const pin = held ? await deps.store.findPin(held.pinId) : null;
      const tool = parts ? pin?.pin.tools.find((candidate) => candidate.name === parts.tool) : null;
      if (held && pin && parts && tool) {
        items.push({ name, kind: "tool", connection: held.name, tool: tool.name });
        texts.push(describeTool(name, tool));
      } else if (held && pin && !parts) {
        items.push({
          name,
          kind: "connection",
          connection: held.name,
          tool: null,
          tools: pin.pin.tools.map((candidate) => candidate.name),
        });
        texts.push(connectionCatalogue(held.name, pin.pin) || `${name} has no tools.`);
      } else {
        items.push({ name, kind: "unknown", connection: held?.name ?? null, tool: null });
        available ??= availableText(await heldIds(request));
        texts.push(`This chat holds no tool or connection ${JSON.stringify(name)}. ${available}`);
      }
    }
    return {
      isError: items.every((item) => item.kind === "unknown"),
      result: { items, text: texts.join("\n\n---\n\n") },
    };
  }

  async function recordedCalls(
    threadId: string,
    turnIds: readonly string[],
    baked: readonly McpBakedConnection[],
  ) {
    const calls = await deps.calls.listForTurns(threadId, turnIds);
    const lines = await Promise.all(
      calls.map(async (call) => {
        const connection = baked.find((held) => held.connectionId === call.connectionId)?.name;
        const id = connection ? toolId(connection, call.toolName) : call.toolName;
        return callLine(id, call.arguments, await endOf(call));
      }),
    );
    const byStub = new Map<string, { turnId: string; toolCallId: string; lines: string[] }>();
    calls.forEach((call, index) => {
      const key = `${call.turnId}\u0000${call.toolCallId}`;
      const stub = byStub.get(key) ?? {
        turnId: call.turnId,
        toolCallId: call.toolCallId,
        lines: [],
      };
      stub.lines.push(`- ${lines[index]}`);
      byStub.set(key, stub);
    });
    return [...byStub.values()].flatMap(({ turnId, toolCallId, lines }) =>
      capLines(lines).map((line) => ({ turnId, toolCallId, line })),
    );
  }

  async function endOf(call: RecordedCall): Promise<string> {
    if (!call.outcomeKind) return "sent, and its end was not recorded, so it may have run";
    if (!call.reply) return call.outcomeKind;
    if ("notKept" in call.reply) return `${call.outcomeKind}; its reply was not kept`;
    try {
      const reply = JSON.parse(new TextDecoder().decode(await deps.replies.get(call.reply.key)));
      return call.outcomeKind === "answered"
        ? answeredStatus(textOf(reply))
        : `${call.outcomeKind}: ${cut(textOf(reply))}`;
    } catch (cause) {
      deps.warn("read a kept reply", cause);
      return `${call.outcomeKind}; its reply was kept but could not be read`;
    }
  }

  return { callConnectionTool, mcpCall, shapeCall, describe, recordedCalls };
}

export type ConnectionTools = ReturnType<typeof createConnectionTools>;

const availableText = (ids: readonly string[]) =>
  ids.length ? `Available tools: ${ids.join(", ")}.` : "No tools are available here.";

const squash = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const tail = (name: string) => squash(name.slice(name.lastIndexOf("/") + 1));

// Points a guess like notes_search, notes.search or a bare search at the one held id it means
function closestId(attempted: string, ids: readonly string[]): string | undefined {
  const near = ids.filter(
    (id) => id !== attempted && (squash(id) === squash(attempted) || tail(id) === tail(attempted)),
  );
  return near.length === 1 ? near[0] : undefined;
}

function unreachableMessage(
  connection: string,
  outcome: Extract<CallOutcome, { kind: "unreachable" }>,
): string {
  if (outcome.reason === "unauthorized") {
    return `${connection} needs the writer to sign in again in Connections.`;
  }
  const may = outcome.sent ? " The call may have run." : "";
  return `${connection} failed (${outcome.message}).${may}`;
}
