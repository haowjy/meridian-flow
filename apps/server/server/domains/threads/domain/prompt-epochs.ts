import { createHash } from "node:crypto";
import type { McpBakedConnection, McpConnectionGrant } from "@meridian/contracts/mcp";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { PromptBake, Thread, Turn } from "@meridian/contracts/threads";
import type { Tool } from "@meridian-flow/runtime/gateway";
import { canonicalizeJsonObject } from "../../../shared/canonical-json.js";
import { orderTurnsByPosition } from "../order-turns.js";
import type { PromptBakeRepository, ThreadRepository } from "../ports/repositories.js";
import { loadLocalActivePath, walkLocalAncestors } from "./active-lineage.js";
import { loadThreadConversationTurns } from "./thread-conversation-context.js";
import { ToolUpdatesMetadataCodec } from "./turn-metadata.js";

export interface PromptEpochReader {
  threads: Pick<ThreadRepository, "findByIdIncludingDeleted">;
  turns: Parameters<typeof loadLocalActivePath>[0];
  promptBakes: Pick<PromptBakeRepository, "findById">;
}

export class PromptBakeNotFoundError extends Error {
  constructor(readonly promptBakeId: string) {
    super(`Prompt bake not found: ${promptBakeId}`);
    this.name = "PromptBakeNotFoundError";
  }
}

export class PromptBakeTurnNotFoundError extends Error {
  constructor(
    readonly turnId: string,
    readonly threadId: string,
  ) {
    super(`Turn ${turnId} is not local to its owner thread ${threadId}`);
    this.name = "PromptBakeTurnNotFoundError";
  }
}

export function bakeIdAt(
  localTurns: readonly Turn[],
  turnId: string,
  initialBakeId: string | null,
): string | null {
  const byId = new Map(localTurns.map((turn) => [turn.id as string, turn]));
  if (!byId.has(turnId)) {
    throw new PromptBakeTurnNotFoundError(turnId, localTurns[0]?.threadId ?? "unknown");
  }
  const ancestors = walkLocalAncestors(byId, turnId as TurnId);
  const boundary = [...ancestors]
    .reverse()
    .find((turn) => turn.status === "complete" && turn.promptBakeId != null);
  return boundary?.promptBakeId ?? initialBakeId;
}

export async function bakeAt(
  deps: PromptEpochReader,
  turn: Pick<Turn, "id" | "threadId">,
  knownLocalTurns?: readonly Turn[],
): Promise<PromptBake | null> {
  const owner = await deps.threads.findByIdIncludingDeleted(turn.threadId as ThreadId);
  if (!owner) throw new Error(`Prompt bake owner thread not found: ${turn.threadId}`);
  const localTurns =
    knownLocalTurns ??
    (await loadLocalActivePath(deps.turns, owner.id as ThreadId, turn.id as TurnId));
  const bakeId = bakeIdAt(localTurns, turn.id, owner.initialPromptBakeId ?? null);
  return bakeById(deps, bakeId);
}

export function bakeIdInEffect(
  thread: Pick<Thread, "id" | "initialPromptBakeId">,
  path: readonly Turn[],
): PromptBake["id"] | null {
  let boundary: Turn | undefined;
  for (const turn of path) {
    if (
      turn.threadId === thread.id &&
      turn.status === "complete" &&
      turn.promptBakeId &&
      (!boundary || turn.position > boundary.position)
    )
      boundary = turn;
  }
  return boundary?.promptBakeId ?? thread.initialPromptBakeId ?? null;
}

export async function bakeInEffect(
  deps: PromptEpochReader,
  thread: Pick<Thread, "id" | "initialPromptBakeId" | "activeLeafTurnId">,
  knownLocalTurns?: readonly Turn[],
): Promise<PromptBake | null> {
  const localTurns =
    knownLocalTurns ??
    (await loadLocalActivePath(deps.turns, thread.id as ThreadId, thread.activeLeafTurnId ?? null));
  return bakeById(deps, bakeIdInEffect(thread, localTurns));
}

async function bakeById(deps: PromptEpochReader, id: string | null): Promise<PromptBake | null> {
  return id ? requireBake(deps, id) : null;
}

async function requireBake(deps: PromptEpochReader, id: string): Promise<PromptBake> {
  const bake = await deps.promptBakes.findById(id);
  if (!bake) throw new PromptBakeNotFoundError(id);
  return bake;
}

export interface HeldToolSurface {
  builtins: Record<string, string>;
  connections: McpBakedConnection[];
  connectionGrant: McpConnectionGrant;
}

export function toolDefinitionHashes(tools: readonly Tool[]): Record<string, string> {
  return Object.fromEntries(
    tools.map((tool) => [
      tool.name,
      createHash("sha256")
        .update(JSON.stringify(canonicalizeJsonObject({ ...tool })))
        .digest("hex"),
    ]),
  );
}

export function declaredTools(bake: Pick<PromptBake, "bakedTools">): Tool[] {
  return Array.isArray(bake.bakedTools) ? (bake.bakedTools as unknown as Tool[]) : [];
}

export function bakedToolSurface(
  bake: Pick<PromptBake, "bakedTools" | "bakedToolAccess" | "bakedConnections">,
): HeldToolSurface {
  const declared = toolDefinitionHashes(declaredTools(bake));
  const deferred = bake.bakedToolAccess?.deferred ?? {};
  return {
    builtins: { ...declared, ...deferred },
    connections: bake.bakedConnections,
    connectionGrant: bake.bakedToolAccess?.connectionGrant ?? {
      call: Object.hasOwn(declared, "mcp_call"),
      describe: Object.hasOwn(declared, "mcp_describe"),
    },
  };
}

export function heldSurfaceAt(bake: PromptBake, activePath: readonly Turn[]): HeldToolSurface {
  let replies: ReplyStatuses | undefined;
  for (const turn of orderTurnsByPosition(activePath).reverse()) {
    if (turn.status !== "complete") continue;
    if (turn.promptBakeId) break;
    if (!isToolUpdateTurn(turn)) continue;
    const metadata = ToolUpdatesMetadataCodec.parse(turn.metadata);
    if (metadata.bakeId !== bake.id) continue;
    replies ??= replyStatuses(activePath);
    if (updateWasShown(metadata, replies)) return metadata.surface;
  }
  return bakedToolSurface(bake);
}

type ReplyStatuses = ReadonlyMap<string, Turn["status"]>;
function replyStatuses(path: readonly Turn[]): ReplyStatuses {
  return new Map(
    path.filter(({ role }) => role === "assistant").map(({ id, status }) => [id, status]),
  );
}

function updateWasShown(metadata: { replyTurnId: string }, replies: ReplyStatuses): boolean {
  const status = replies.get(metadata.replyTurnId);
  return status != null && status !== "error" && status !== "cancelled";
}

export function inactiveToolUpdateIds(
  activePath: readonly Turn[],
  bakeId: PromptBake["id"] | null,
): Set<string> {
  let replies: ReplyStatuses | undefined;
  const unseen = new Set<string>();
  for (const turn of activePath) {
    if (!isToolUpdateTurn(turn)) continue;
    replies ??= replyStatuses(activePath);
    const metadata = ToolUpdatesMetadataCodec.parse(turn.metadata);
    if (metadata.bakeId !== bakeId || !updateWasShown(metadata, replies)) unseen.add(turn.id);
  }
  return unseen;
}

export function isToolUpdateTurn(turn: Pick<Turn, "role" | "metadata">): boolean {
  const metadata = turn.metadata;
  return (
    turn.role === "system" &&
    metadata !== null &&
    typeof metadata === "object" &&
    !Array.isArray(metadata) &&
    metadata.kind === "system_update" &&
    metadata.section === "tool_updates"
  );
}

type HeldSurfaceReader = Omit<PromptEpochReader, "turns"> & {
  turns: Parameters<typeof loadThreadConversationTurns>[0]["turns"];
};

export async function readHeldSurface(
  deps: HeldSurfaceReader,
  thread: Thread,
  cutoff?: Turn,
): Promise<HeldToolSurface | null> {
  const path = await loadThreadConversationTurns(deps, thread, cutoff?.id as TurnId | undefined);
  const bake = await bakeInEffect(deps, thread, path);
  return bake ? heldSurfaceAt(bake, path) : null;
}
