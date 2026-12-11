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

export type InheritedViewState = {
  view: InheritedView | null;
  failed: boolean;
  retry: () => void;
};

const NOT_A_FORK: InheritedViewState = { view: null, failed: false, retry: () => undefined };

export function useInheritedView(
  thread: Pick<Thread, "id" | "originType"> | null,
  optimistic: InheritedView | null,
): InheritedViewState {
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

  const view = useMemo<InheritedView | null>(() => {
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

  if (!isFork) return NOT_A_FORK;
  return {
    view,
    failed: false,
    retry: () => undefined,
  };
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
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlightRef = useRef<AbortController | null>(null);

  useEffect(() => {
    inFlightRef.current?.abort();
    inFlightRef.current = null;
    setLoading(false);
    setFailed(false);
    return () => {
      inFlightRef.current?.abort();
      inFlightRef.current = null;
    };
  }, [threadId]);

  const loadMore = useCallback(() => {
    if (!hasOlderTurns || !olderCursor || inFlightRef.current) return;
    const controller = new AbortController();
    inFlightRef.current = controller;
    setLoading(true);
    setFailed(false);
    void readThreadTranscript(
      threadId,
      {
        range: "effective",
        order: "newest_first",
        unit: "turn",
        limit: OLDER_PAGE_LIMIT,
        cursor: olderCursor,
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
        setFailed(true);
      })
      .finally(() => {
        if (inFlightRef.current === controller) {
          inFlightRef.current = null;
          setLoading(false);
        }
      });
  }, [actions, hasOlderTurns, olderCursor, threadId]);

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
