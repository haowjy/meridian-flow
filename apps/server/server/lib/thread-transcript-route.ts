import type { TranscriptPageResponse } from "@meridian/contracts/protocol";
import type { TurnId, UserId } from "@meridian/contracts/runtime";
import { createError } from "nitro/h3";
import {
  InvalidTranscriptCursorError,
  readTranscriptPage,
  requireThreadOwner,
  type ThreadRepositories,
  type ThreadRepository,
  type TranscriptPageInput,
} from "../domains/threads/index.js";
import { toClientSafeBlocks } from "../domains/threads/thread-snapshot.js";

export interface ThreadTranscriptRouteDeps {
  repos: Pick<ThreadRepositories, "readSnapshot" | "threads" | "turns" | "blocks">;
  threads: Pick<ThreadRepository, "findByIdIncludingDeleted">;
}

function singleString(query: Record<string, unknown>, key: string): string | undefined {
  const value = query[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw createError({ statusCode: 400, message: `Invalid ${key}` });
  return value;
}

export function parseTranscriptPageQuery(query: Record<string, unknown>): TranscriptPageInput {
  const order = singleString(query, "order") ?? "newest_first";
  const unit = singleString(query, "unit") ?? "item";
  const range = singleString(query, "range") ?? "effective";
  const rawLimit = singleString(query, "limit");
  const cursor = singleString(query, "cursor");
  const rawCrossSegments = singleString(query, "crossSegments");
  if (
    rawCrossSegments !== undefined &&
    rawCrossSegments !== "true" &&
    rawCrossSegments !== "false"
  ) {
    throw createError({ statusCode: 400, message: "Invalid crossSegments" });
  }
  if (order !== "newest_first" && order !== "oldest_first") {
    throw createError({ statusCode: 400, message: "Invalid order" });
  }
  if (unit !== "item" && unit !== "turn")
    throw createError({ statusCode: 400, message: "Invalid unit" });
  if (range !== "effective" && range !== "inherited")
    throw createError({ statusCode: 400, message: "Invalid range" });
  const limit =
    rawLimit === undefined ? 40 : /^\d+$/.test(rawLimit) ? Number(rawLimit) : Number.NaN;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw createError({ statusCode: 400, message: "Invalid limit" });
  }
  return {
    order,
    unit,
    range,
    limit,
    ...(cursor === undefined ? {} : { cursor }),
    ...(rawCrossSegments === "true" ? { crossSegments: true } : {}),
  };
}

export async function handleReadThreadTranscript(
  deps: ThreadTranscriptRouteDeps,
  input: { threadId: string; userId: UserId; query: Record<string, unknown> },
): Promise<TranscriptPageResponse> {
  const pageInput = parseTranscriptPageQuery(input.query);
  const thread = await requireThreadOwner({ threads: deps.threads }, input.threadId, input.userId, {
    read: true,
  });
  try {
    const page = await readTranscriptPage(deps.repos, thread, pageInput);
    const allEntries = [...page.entries, ...(page.unsettledTail ?? [])];
    const localParents = allEntries
      .filter((entry) => entry.turn.threadId === thread.id)
      .map((entry) => (entry.turn.prevTurnId ?? null) as TurnId | null);
    const siblingsByParent =
      localParents.length > 0
        ? await deps.repos.turns.listSiblingIdsByParents(thread.id, localParents)
        : new Map<TurnId | null, string[]>();
    const mapEntry = <
      E extends {
        turn: (typeof page.entries)[number]["turn"];
        blocks: (typeof page.entries)[number]["blocks"];
      },
    >(
      entry: E,
    ): E => ({
      ...entry,
      turn:
        entry.turn.threadId === thread.id
          ? {
              ...entry.turn,
              siblingIds: siblingsByParent.get(
                (entry.turn.prevTurnId ?? null) as TurnId | null,
              ) ?? [entry.turn.id],
            }
          : entry.turn,
      blocks: toClientSafeBlocks(entry.blocks),
    });
    return {
      ...page,
      entries: page.entries.map(mapEntry),
      ...(page.unsettledTail
        ? {
            unsettledTail: page.unsettledTail.map(mapEntry),
          }
        : {}),
    };
  } catch (error) {
    if (error instanceof InvalidTranscriptCursorError) {
      throw createError({ statusCode: 400, message: error.message });
    }
    if (error instanceof RangeError) throw createError({ statusCode: 400, message: error.message });
    throw error;
  }
}
