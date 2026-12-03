import type { McpBakedConnection } from "@meridian/contracts/mcp";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { PromptBake, Turn } from "@meridian/contracts/threads";
import type { Tool } from "@meridian-flow/runtime/gateway";
import {
  type HeldToolSurface,
  nextTurnPosition,
  toolDefinitionHashes,
} from "../../threads/index.js";
import { renderInputSchema } from "../tools/invalid-arguments.js";
import type { ResolvedToolSurface, ToolRegistry } from "../tools/types.js";
import { contentForBlockInput } from "./block-helpers.js";
import { createLocalTurn } from "./local-turn.js";

const NOTICE_BYTES = 16_384;

export interface PendingToolUpdate {
  bakeId: PromptBake["id"];
  surface: HeldToolSurface;
  notice: string;
  addedConnections: McpBakedConnection[];
}

export function resolveHeldTools(
  held: HeldToolSurface,
  declared: readonly Tool[],
  registry: ToolRegistry,
): ResolvedToolSurface {
  const declaredHashes = toolDefinitionHashes(declared);
  const builtins = new Map<string, Tool>();
  const deferred = new Set<string>();
  for (const [name, hash] of Object.entries(held.builtins)) {
    const registration = registry.getRegistration(name);
    if (registration?.execution.type !== "server") continue;
    builtins.set(name, registration.definition);
    if (declaredHashes[name] !== hash) deferred.add(name);
  }
  return {
    builtins,
    deferred,
    connections: { grant: held.connectionGrant, triples: held.connections },
  };
}

export function compareToolSurface(input: {
  bakeId: PromptBake["id"];
  declared: readonly Tool[];
  held: HeldToolSurface;
  definitions: Tool[];
  connections: McpBakedConnection[];
  connectionGrant: HeldToolSurface["connectionGrant"];
}): PendingToolUpdate | undefined {
  const { declared, held, definitions, connections } = input;
  const declaredHashes = toolDefinitionHashes(declared);
  const builtinHashes = toolDefinitionHashes(definitions);
  const surface: HeldToolSurface = {
    builtins: builtinHashes,
    connections,
    connectionGrant: input.connectionGrant,
  };
  const changes = definitions.filter(({ name }) => builtinHashes[name] !== held.builtins[name]);
  const removed = Object.keys(held.builtins).filter((name) => !Object.hasOwn(builtinHashes, name));
  const before = new Map(held.connections.map((connection) => [connection.name, connection]));
  const after = new Set(connections.map(({ name }) => name));
  const connectionsRemoved = held.connections.filter(({ name }) => !after.has(name));
  const changedConnections = connections.filter(({ name, connectionId, pinId }) => {
    const previous = before.get(name);
    return previous?.connectionId !== connectionId || previous.pinId !== pinId;
  });
  const grantChanged = (["call", "describe"] as const).filter(
    (kind) => held.connectionGrant[kind] !== surface.connectionGrant[kind],
  );
  if (
    !grantChanged.length &&
    !changes.length &&
    !removed.length &&
    !connectionsRemoved.length &&
    !changedConnections.length
  )
    return;

  const canDescribe =
    Object.hasOwn(declaredHashes, "mcp_describe") && Object.hasOwn(builtinHashes, "mcp_describe");
  const direct = changes.filter(({ name }) => Object.hasOwn(declaredHashes, name));
  const deferred = changes.filter(({ name }) => !Object.hasOwn(declaredHashes, name));
  const notes = [
    ...grantChanged.map(
      (kind) =>
        `Connection tools can ${surface.connectionGrant[kind] ? "now" : "no longer"} be ${kind === "call" ? "called with mcp_call" : "described with mcp_describe"}.`,
    ),
    ...removed.map((name) => `Built-in no longer available: ${name}.`),
    ...changedConnections.map(({ name, connectionId }) => {
      const previous = before.get(name);
      const change = !previous
        ? "added"
        : previous.connectionId !== connectionId
          ? "replaced"
          : "re-pinned";
      return `Connection ${change}: ${name}.${canDescribe ? " Use mcp_describe with the connection name for its current tools." : ""}`;
    }),
    ...connectionsRemoved.map(({ name }) => `Connection removed: ${name}.`),
  ];
  const detailed = [
    ...direct.map(
      (tool) =>
        `${tool.name}: This definition replaces the earlier one.\n${tool.description}\n${renderInputSchema(tool)}`,
    ),
    ...deferred.map(
      (tool) =>
        `${tool.name} — ${tool.description.split("\n", 1)[0].trim()}. Call through mcp_call${canDescribe ? "; use mcp_describe for its input schema" : ""}.`,
    ),
    ...notes,
  ].join("\n\n");
  const short = [
    ...direct.map(
      ({ name }) =>
        `Definition changed: ${name}.${canDescribe ? " Use mcp_describe for the current input schema." : ""}`,
    ),
    ...deferred.map(
      ({ name }) =>
        `Call ${name} through mcp_call.${canDescribe ? " Use mcp_describe for its input schema." : ""}`,
    ),
    ...notes,
  ].join("\n");
  return {
    bakeId: input.bakeId,
    surface,
    notice:
      `Tool availability changed.\n${Buffer.byteLength(detailed) <= NOTICE_BYTES ? detailed : short}`.trim(),
    addedConnections: changedConnections.filter(
      ({ name, connectionId }) => before.get(name)?.connectionId !== connectionId,
    ),
  };
}

export function toolUpdateTurn(
  threadId: ThreadId,
  replyTurnId: TurnId,
  previous: Pick<Turn, "id" | "position"> | null,
  update: PendingToolUpdate,
) {
  const turn: Turn = {
    ...createLocalTurn({
      threadId,
      position: nextTurnPosition(previous),
      prevTurnId: (previous?.id as TurnId | undefined) ?? null,
      role: "system",
      origin: "system",
      status: "complete",
      metadata: {
        kind: "system_update",
        section: "tool_updates",
        bakeId: update.bakeId,
        replyTurnId,
        surface: { ...update.surface },
      },
    }),
    completedAt: new Date().toISOString(),
  };
  const block = contentForBlockInput({
    id: turn.id,
    turnId: turn.id,
    blockType: "text",
    textContent: update.notice,
    sequence: 0,
    status: "complete",
  });
  return { turn, block };
}
