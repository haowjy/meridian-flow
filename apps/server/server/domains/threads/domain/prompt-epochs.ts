import type { ThreadId } from "@meridian/contracts/runtime";
import type { JsonObject, JsonValue, PromptBake, Thread, Turn } from "@meridian/contracts/threads";
import type {
  PromptBakeRepository,
  ThreadRepository,
  TurnRepository,
} from "../ports/repositories.js";

export interface PromptEpochReader {
  threads: Pick<ThreadRepository, "findByIdIncludingDeleted">;
  turns: Pick<TurnRepository, "listByThread">;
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
  const turns = [...localTurns].sort((left, right) => left.position - right.position);
  const cutoffIndex = turns.findIndex((turn) => turn.id === turnId);
  if (cutoffIndex < 0) {
    throw new PromptBakeTurnNotFoundError(turnId, turns[0]?.threadId ?? "unknown");
  }

  const boundary = [...turns.slice(0, cutoffIndex + 1)]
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
  const localTurns = knownLocalTurns ?? (await deps.turns.listByThread(owner.id as ThreadId));
  const bakeId = bakeIdAt(localTurns, turn.id, owner.initialPromptBakeId ?? null);
  return bakeById(deps, bakeId);
}

export async function bakeInEffect(
  deps: PromptEpochReader,
  thread: Pick<Thread, "id" | "initialPromptBakeId">,
  knownLocalTurns?: readonly Turn[],
): Promise<PromptBake | null> {
  const localTurns = knownLocalTurns ?? (await deps.turns.listByThread(thread.id as ThreadId));
  const latestLocalTurn = [...localTurns]
    .sort((left, right) => left.position - right.position)
    .at(-1);
  const bakeId = latestLocalTurn
    ? bakeIdAt(localTurns, latestLocalTurn.id, thread.initialPromptBakeId ?? null)
    : (thread.initialPromptBakeId ?? null);
  return bakeById(deps, bakeId);
}

async function bakeById(deps: PromptEpochReader, id: string | null): Promise<PromptBake | null> {
  return id ? requireBake(deps, id) : null;
}

async function requireBake(deps: PromptEpochReader, id: string): Promise<PromptBake> {
  const bake = await deps.promptBakes.findById(id);
  if (!bake) throw new PromptBakeNotFoundError(id);
  return bake;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return (
    value !== undefined && value !== null && typeof value === "object" && !Array.isArray(value)
  );
}

function hasCommandProperty(schema: JsonValue | undefined): boolean {
  if (!isObject(schema)) return false;
  if (isObject(schema.properties) && "command" in schema.properties) return true;
  return [schema.oneOf, schema.anyOf].some(
    (branches) => Array.isArray(branches) && branches.some(hasCommandProperty),
  );
}

export function bakeIsStale(bake: PromptBake): boolean {
  return (
    bake.composedSystemPrompt.includes("Tools you can call by name\nCall these tools directly.") ||
    (Array.isArray(bake.bakedTools) &&
      bake.bakedTools.some(
        (tool) => isObject(tool) && tool.name === "write" && hasCommandProperty(tool.inputSchema),
      ))
  );
}
