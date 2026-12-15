import type { McpBakedConnection } from "@meridian/contracts/mcp";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { PromptBake, Turn } from "@meridian/contracts/threads";
import type { Tool } from "@meridian-flow/runtime/gateway";
import {
  type HeldToolSurface,
  nextTurnPosition,
  toolDefinitionHashes,
} from "../../../threads/index.js";
import { renderInputSchema } from "../../tools/invalid-arguments.js";
import type { ResolvedToolSurface, ToolRegistry } from "../../tools/types.js";
import { contentForBlockInput } from "../block-helpers.js";
import { createLocalTurn } from "../controls/local-turn.js";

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
  const connectionChanges: Record<"added" | "replaced" | "re-pinned", McpBakedConnection[]> = {
    added: [],
    replaced: [],
    "re-pinned": [],
  };
  for (const connection of connections) {
    const previous = before.get(connection.name);
    if (!previous) connectionChanges.added.push(connection);
    else if (previous.connectionId !== connection.connectionId)
      connectionChanges.replaced.push(connection);
    else if (previous.pinId !== connection.pinId) connectionChanges["re-pinned"].push(connection);
  }
  const addedConnections = [...connectionChanges.added, ...connectionChanges.replaced];
  const connectionsChanged = addedConnections.length || connectionChanges["re-pinned"].length;
  const grantChanged = (["call", "describe"] as const).filter(
    (kind) => held.connectionGrant[kind] !== surface.connectionGrant[kind],
  );
  if (
    !grantChanged.length &&
    !changes.length &&
    !removed.length &&
    !connectionsRemoved.length &&
    !connectionsChanged
  )
    return;

  const canCall = Object.hasOwn(builtinHashes, "mcp_call");
  const canDescribe = Object.hasOwn(builtinHashes, "mcp_describe");
  const direct = changes.filter(({ name }) => Object.hasOwn(declaredHashes, name));
  const deferred = changes.filter(({ name }) => !Object.hasOwn(declaredHashes, name));
  const connectionNotes = Object.entries({ ...connectionChanges, removed: connectionsRemoved });
  const notes = [
    ...grantChanged.map(
      (kind) =>
        `Connection tools can ${surface.connectionGrant[kind] ? "now" : "no longer"} be ${kind === "call" ? "called with mcp_call" : "described with mcp_describe"}.`,
    ),
    ...(removed.length ? [`Built-ins no longer available: ${removed.join(", ")}.`] : []),
    ...connectionNotes.flatMap(([change, entries]) =>
      entries.length
        ? [`Connections ${change}: ${entries.map(({ name }) => name).join(", ")}.`]
        : [],
    ),
    ...(connectionsChanged && canDescribe && input.connectionGrant.describe
      ? ["Use mcp_describe with a connection name for its current tools."]
      : []),
  ];
  const callRoute = changes.length
    ? [
        canCall && changes.some(({ name }) => name !== "mcp_call")
          ? `Call these built-ins directly or through mcp_call${changes.some(({ name }) => name === "mcp_call") ? " (except mcp_call itself)" : ""}.`
          : "Call these built-ins directly.",
      ]
    : [];
  const schemaRoute = (withoutSchema: readonly Tool[]) =>
    canDescribe && withoutSchema.some(({ name }) => name !== "mcp_describe")
      ? [
          `Use mcp_describe for input schemas not shown here${withoutSchema.some(({ name }) => name === "mcp_describe") ? ", except its own" : ""}.`,
        ]
      : [];
  const heading = "Tool availability changed.";
  const detailed = [
    heading,
    ...direct.map(
      (tool) =>
        `${tool.name}: This definition replaces the earlier one.\n${tool.description}\n${renderInputSchema(tool)}`,
    ),
    ...deferred.map((tool) => {
      const summary = tool.description.split("\n", 1)[0].trim();
      const punctuated = /[.!?]$/.test(summary) ? summary : `${summary}.`;
      return `${tool.name} — ${punctuated}`;
    }),
    ...callRoute,
    ...schemaRoute(deferred),
    ...notes,
  ];
  const detail = detailed.reduce(
    (text, entry, index) =>
      index === 0
        ? entry
        : `${text}${entry.includes("\n") || detailed[index - 1].includes("\n") ? "\n\n" : "\n"}${entry}`,
    "",
  );
  const short = [
    heading,
    ...(direct.length
      ? [`Definitions changed: ${direct.map(({ name }) => name).join(", ")}.`]
      : []),
    ...(deferred.length
      ? [`Built-ins added: ${deferred.map(({ name }) => name).join(", ")}.`]
      : []),
    ...callRoute,
    ...schemaRoute(changes),
    ...notes,
  ].join("\n");
  return {
    bakeId: input.bakeId,
    surface,
    notice: new TextEncoder().encode(detail).byteLength <= NOTICE_BYTES ? detail : short,
    addedConnections,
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
