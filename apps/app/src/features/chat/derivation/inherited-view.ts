import type { Thread, Turn } from "@meridian/contracts/protocol";
import { inConversation } from "@meridian/contracts/threads";
import type { InheritedTranscript } from "@meridian/thread-client";
import { EMPTY_OLDER_TURNS } from "@meridian/thread-client/sync";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { readThreadTranscript } from "@/client/api/threads-api";
import { useThreadActions, useThreadStore } from "@/client/stores";

export type SourceOwner = {
  threadId: string;
  title: string | null;
  trashed: boolean;
};

export type InheritedView = {
  transcript: InheritedTranscript;
  owners: ReadonlyMap<string, SourceOwner>;
};

const OLDER_PAGE_LIMIT = 50;

export function useInheritedView(
  thread: Pick<Thread, "id" | "originType"> | null,
  optimistic: InheritedView | null,
): InheritedView | null {
  const isFork = thread?.originType === "fork";
  const threadId = thread?.id ?? "";
  const inherited = useThreadStore((state) =>
    isFork ? state.syncedByThread[threadId]?.inherited : undefined,
  );

  return useMemo<InheritedView | null>(() => {
    if (!isFork) return null;
    if (inherited && (inherited.turns.length > 0 || inherited.owners.size > 0)) {
      const ownerByTurnId = new Map<string, string>();
      for (const turn of inherited.turns) {
        ownerByTurnId.set(turn.id, turn.threadId);
      }
      return {
        transcript: { turns: [...inherited.turns], ownerByTurnId },
        owners: inherited.owners,
      };
    }
    return optimistic;
  }, [inherited, isFork, optimistic]);
}

export type OlderTurnsLoader = {
  hasOlderTurns: boolean;
  loading: boolean;
  failed: boolean;
  loadMore: () => void;
};

export function useOlderTurns(threadId: string): OlderTurnsLoader {
  const actions = useThreadActions();
  const older = useThreadStore(
    (state) => state.syncedByThread[threadId]?.older ?? EMPTY_OLDER_TURNS,
  );
  const inFlightRef = useRef<AbortController | null>(null);

  useEffect(() => {
    inFlightRef.current?.abort();
    inFlightRef.current = null;
    return () => {
      if (inFlightRef.current) {
        inFlightRef.current.abort();
        inFlightRef.current = null;
        actions.setOlderStatus(threadId, "more");
      }
    };
  }, [actions, threadId]);

  const loadMore = useCallback(() => {
    if (older.status === "exhausted" || older.status === "loading" || !older.cursor) return;
    if (inFlightRef.current) return;
    const controller = new AbortController();
    inFlightRef.current = controller;
    actions.setOlderStatus(threadId, "loading");
    void readThreadTranscript(
      threadId,
      {
        range: "effective",
        order: "newest_first",
        unit: "turn",
        limit: OLDER_PAGE_LIMIT,
        cursor: older.cursor,
        crossSegments: true,
      },
      controller.signal,
    )
      .then((page) => {
        if (controller.signal.aborted) return;
        actions.prependOlderTurns(threadId, {
          turns: page.entries.map((entry) => ({ ...entry.turn, blocks: entry.blocks })),
          owners: page.owners,
          hasMore: page.hasMore,
          nextCursor: page.hasMore ? (page.nextCursor ?? null) : null,
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        actions.setOlderStatus(threadId, "failed");
      })
      .finally(() => {
        if (inFlightRef.current === controller) {
          inFlightRef.current = null;
        }
      });
  }, [actions, older.cursor, older.status, threadId]);

  return {
    hasOlderTurns: older.status !== "exhausted",
    loading: older.status === "loading",
    failed: older.status === "failed",
    loadMore,
  };
}

export function optimisticForkPrefix(input: {
  source: Pick<Thread, "id" | "title">;
  sourceInherited: InheritedView | null;
  localTurns: readonly Turn[];
  cutoffTurnId: string;
}): InheritedView | null {
  const { source, sourceInherited, localTurns, cutoffTurnId } = input;
  const inheritedTurns = sourceInherited?.transcript.turns ?? [];
  const all = [...inheritedTurns, ...localTurns.filter(inConversation)];
  const cutoff = all.findIndex((turn) => turn.id === cutoffTurnId);
  if (cutoff < 0) return null;
  const turns = all
    .slice(0, cutoff + 1)
    .map((turn) => (turn.responses?.length ? { ...turn, responses: [] } : turn));
  const ownerByTurnId = new Map<string, string>();
  for (const turn of turns)
    ownerByTurnId.set(
      turn.id,
      sourceInherited?.transcript.ownerByTurnId.get(turn.id) ?? turn.threadId ?? source.id,
    );
  const owners = new Map(sourceInherited?.owners ?? []);
  owners.set(source.id, { threadId: source.id, title: source.title, trashed: false });
  return { transcript: { turns, ownerByTurnId }, owners };
}
