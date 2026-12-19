import type {
  ShownLink as CorrespondenceShownLink,
  documentObservation,
  FrontierLookup,
  ObservationFrontier,
  ReplyMutations,
  ShownBlock,
} from "@meridian/agent-edit/integration";
import type { LinkView, ProjectId } from "@meridian/contracts";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { SpelledLinkFact } from "@meridian/markup/links";

export type DocumentObservation = ReturnType<typeof documentObservation>;
export type { FrontierLookup, ObservationFrontier, ReplyMutations, ShownBlock };

export interface ShownLink extends CorrespondenceShownLink {
  view: string;
}

export interface ShownLinkShowing {
  documentId: string;
  holderUri: string;
  view: LinkView;
  links: readonly SpelledLinkFact[];
}

export const TREE_NAMES_ROOM = "tree";

export const instructionRoomKey = (documentId: string) => `instructions:${documentId}`;

export type FrontierRooms =
  | { room: string }
  | { rooms: readonly string[] }
  | { documentId: string }
  | { documentIds: readonly string[] };

export interface ResultEvidence {
  shown: readonly ShownLinkShowing[];
  frontier?: ObservationFrontier;
  documents?: readonly ObservationFrontier[];
  names?: ObservationFrontier;
  instructions?: readonly string[];
}

export function evidenceFrontiers(
  blockId: string,
  evidence: Pick<ResultEvidence, "frontier" | "names" | "documents" | "instructions">,
): { blockId: string; frontier: ObservationFrontier }[] {
  const instructionFrontiers: ObservationFrontier[] = (evidence.instructions ?? []).map(
    (documentId) => ({ room: instructionRoomKey(documentId), snapshot: new Uint8Array() }),
  );
  const byRoom = new Map(
    [
      evidence.frontier,
      evidence.names,
      ...(evidence.documents ?? []),
      ...instructionFrontiers,
    ].flatMap((frontier) => (frontier ? [[frontier.room, frontier] as const] : [])),
  );
  return [...byRoom.values()].map((frontier) => ({ blockId, frontier }));
}

export interface StoredEvidence {
  projectId: ProjectId;
  threadId: string;
  turnId: string;
  shown: readonly ShownLinkShowing[];
  frontiers: readonly { blockId: string; frontier: ObservationFrontier }[];
}

export function linkViewKey(view: LinkView): string {
  return view.kind === "draft" ? `draft:${view.draftId}` : "live";
}

export interface LineageSegment {
  threadId: ThreadId;
  leafTurnId: TurnId | null;
}

export interface ThreadLineageLookup {
  thread(threadId: ThreadId): Promise<{
    originType: string | null;
    originTurnId: string | null;
    activeLeafTurnId: string | null;
  } | null>;
  turn(turnId: string): Promise<{ threadId: string } | null>;
}

export async function shownLinkLineage(
  threadId: ThreadId,
  lookup: ThreadLineageLookup,
): Promise<LineageSegment[]> {
  const first = await lookup.thread(threadId);
  if (!first) return [];
  const segments: LineageSegment[] = [
    { threadId, leafTurnId: (first.activeLeafTurnId as TurnId | null) ?? null },
  ];
  const visited = new Set<string>([threadId]);
  let current = first;
  for (;;) {
    if (current.originType !== "fork" || !current.originTurnId) return segments;
    const cutoff = await lookup.turn(current.originTurnId);
    if (!cutoff || visited.has(cutoff.threadId)) return segments;
    const nextThreadId = cutoff.threadId as ThreadId;
    visited.add(nextThreadId);
    segments.push({ threadId: nextThreadId, leafTurnId: current.originTurnId as TurnId });
    const nextThread = await lookup.thread(nextThreadId);
    if (!nextThread) return segments;
    current = nextThread;
  }
}

export function latestShowings(rows: readonly ShownLink[]): ShownLink[] {
  const latest = new Map<string, ShownLink>();
  for (const row of rows) {
    const key = JSON.stringify([row.ref, row.address, row.holderUri, row.view]);
    const existing = latest.get(key);
    if (!existing || existing.at < row.at) latest.set(key, row);
  }
  return [...latest.values()].sort((a, b) => a.at - b.at);
}
