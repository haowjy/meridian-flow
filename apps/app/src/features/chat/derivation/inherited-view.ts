import type { Thread, Turn } from "@meridian/contracts/protocol";
import { inConversation } from "@meridian/contracts/threads";
import type { InheritedTranscript } from "@meridian/thread-client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  const inheritedTurns = useThreadStore((state) =>
    isFork ? state.syncedByThread[threadId]?.inheritedTurns : undefined,
  );
  const inheritedOwnerByTurnId = useThreadStore((state) =>
    isFork ? state.syncedByThread[threadId]?.inheritedOwnerByTurnId : undefined,
  );
  const inheritedOwners = useThreadStore((state) =>
    isFork ? state.syncedByThread[threadId]?.inheritedOwners : undefined,
  );

  return useMemo<InheritedView | null>(() => {
    if (!isFork) return null;
    if (inheritedTurns && inheritedOwnerByTurnId && inheritedOwners) {
      if (inheritedTurns.length > 0 || inheritedOwners.size > 0) {
        return {
          transcript: { turns: inheritedTurns, ownerByTurnId: inheritedOwnerByTurnId },
          owners: inheritedOwners,
        };
      }
    }
    return optimistic;
  }, [isFork, inheritedTurns, inheritedOwnerByTurnId, inheritedOwners, optimistic]);
}

export type OlderTurnsLoader = {
  hasOlderTurns: boolean;
  loading: boolean;
  failed: boolean;
  loadMore: () => void;
};

export function useOlderTurns(threadId: string): OlderTurnsLoader {
  const actions = useThreadActions();
  const hasOlderTurns = useThreadStore(
    (state) => state.syncedByThread[threadId]?.hasOlderTurns ?? false,
  );
  const olderCursor = useThreadStore(
    (state) => state.syncedByThread[threadId]?.olderCursor ?? null,
  );
  const snapshotFailed = useThreadStore(
    (state) => state.syncedByThread[threadId]?.olderTurnsFailed ?? false,
  );
  const [loading, setLoading] = useState(false);
  const [pageFailed, setPageFailed] = useState(false);
  const inFlightRef = useRef<AbortController | null>(null);

  useEffect(() => {
    inFlightRef.current?.abort();
    inFlightRef.current = null;
    setLoading(false);
    setPageFailed(false);
    return () => {
      inFlightRef.current?.abort();
      inFlightRef.current = null;
    };
  }, [threadId]);

  const loadMore = useCallback(() => {
    if (!hasOlderTurns || inFlightRef.current) return;
    if (!olderCursor && !snapshotFailed) return;
    const controller = new AbortController();
    inFlightRef.current = controller;
    setLoading(true);
    setPageFailed(false);
    void readThreadTranscript(
      threadId,
      {
        range: olderCursor ? "effective" : "inherited",
        order: "newest_first",
        unit: "turn",
        limit: OLDER_PAGE_LIMIT,
        ...(olderCursor ? { cursor: olderCursor } : {}),
        crossSegments: true,
      },
      controller.signal,
    )
      .then((page) => {
        if (controller.signal.aborted) return;
        const localTurns: Turn[] = [];
        const inheritedTurns: Turn[] = [];
        const inheritedOwnerByTurnId = new Map<string, string>();
        for (const entry of page.entries) {
          const turn: Turn = { ...entry.turn, blocks: entry.blocks };
          if (entry.ownerThreadId === threadId) {
            localTurns.push(turn);
          } else {
            inheritedTurns.push(turn);
            inheritedOwnerByTurnId.set(entry.turn.id, entry.ownerThreadId);
          }
        }
        actions.prependOlderTurns(threadId, {
          localTurns,
          inheritedTurns,
          inheritedOwnerByTurnId,
          owners: page.owners,
          hasOlderTurns: page.hasMore,
          olderCursor: page.hasMore ? (page.nextCursor ?? null) : null,
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        setPageFailed(true);
      })
      .finally(() => {
        if (inFlightRef.current === controller) {
          inFlightRef.current = null;
          setLoading(false);
        }
      });
  }, [actions, hasOlderTurns, olderCursor, snapshotFailed, threadId]);

  const failed = pageFailed || (snapshotFailed && !loading);
  return { hasOlderTurns, loading, failed, loadMore };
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
