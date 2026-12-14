import type { ThreadSnapshotResponse, Turn, TurnStatus } from "@meridian/contracts/protocol";
import { isTerminalTurnStatus } from "@meridian/contracts/threads";
import {
  type AskReceipt,
  askReceipt,
  type ChatAsks,
  EMPTY_CHAT_ASKS,
  INITIAL_RUN_STATE_SLICE,
  OPTIMISTIC_TURN_ID_PREFIX,
  type OpenAsk,
  openAsk,
  type RunStateSlice,
  type RunStateView,
} from "@meridian/thread-client";
import * as sync from "@meridian/thread-client/sync";
import {
  EMPTY_SYNCED_THREAD,
  type SyncedThread,
  type SyncObservation,
} from "@meridian/thread-client/sync";
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { createStore, type StoreApi, useStore } from "zustand";
import { devtools } from "zustand/middleware";
import { useShallow } from "zustand/react/shallow";
import { useOptionalAccountEpochSignal } from "@/client/account/account-context";
import { announceError } from "@/client/announcements";
import {
  getChatSubmissionAccountId,
  isThreadAwaitingCreation,
  subscribeChatSubmissions,
} from "@/client/chat-submissions";
import { buildOptimisticUserTurn } from "./build-optimistic-user-turn";
import { createThreadCache, type ThreadCachePort } from "./thread-cache";
import type { ThreadStoreActions, ThreadStoreState } from "./types";

type PendingCreationState = {
  threadIds: Record<string, true>;
};

type ThreadStoreSliceState = ThreadStoreState & {
  pendingCreation: PendingCreationState;
};

type ThreadStoreSlice = ThreadStoreSliceState & ThreadStoreActions;

type ThreadStoreConfig = {
  threadCache: ThreadCachePort;
};

type ThreadStoreApi = StoreApi<ThreadStoreSlice>;

function liveThreadListPatchForTurnStatus(status: TurnStatus) {
  if (status === "awaiting_answer") {
    return { chatState: { state: "needs_you" as const, reason: "ask" as const } };
  }

  if (status === "pending" || status === "streaming") {
    return { chatState: { state: "working" as const, reason: null } };
  }

  return null;
}

function selectThreadActions(state: ThreadStoreSlice): ThreadStoreActions {
  return {
    findServerTurn: state.findServerTurn,
    runState: state.runState,
    syncPorts: state.syncPorts,
    setStreamingThreadId: state.setStreamingThreadId,
    ensureThread: state.ensureThread,
    ensureOptimisticUserTurn: state.ensureOptimisticUserTurn,
    applyThreadSnapshot: state.applyThreadSnapshot,
    acknowledgeUserTurn: state.acknowledgeUserTurn,
    removeOptimisticUserTurn: state.removeOptimisticUserTurn,
    prependOlderTurns: state.prependOlderTurns,
    setOlderStatus: state.setOlderStatus,
    invalidateThreadSnapshot: state.invalidateThreadSnapshot,
    patchOptimisticTurnStatus: state.patchOptimisticTurnStatus,
    pruneStaleAssistantTurns: state.pruneStaleAssistantTurns,
    removeTurns: state.removeTurns,
    dispatchRunState: state.dispatchRunState,
    updateAsks: state.updateAsks,
    markPendingCreation: state.markPendingCreation,
    clearPendingCreation: state.clearPendingCreation,
  };
}

export function createThreadStore(config: ThreadStoreConfig): ThreadStoreApi {
  const { threadCache } = config;
  return createStore<ThreadStoreSlice>()(
    devtools(
      (set, get) => {
        const readCell = (threadId: string): SyncedThread | undefined =>
          get().syncedByThread[threadId];
        const cellOf = (threadId: string): SyncedThread =>
          readCell(threadId) ?? EMPTY_SYNCED_THREAD;
        const writeCell = (threadId: string, next: SyncedThread) =>
          set((state) => ({ syncedByThread: { ...state.syncedByThread, [threadId]: next } }));
        const update = (threadId: string, change: (synced: SyncedThread) => SyncedThread) => {
          const current = cellOf(threadId);
          const next = change(current);
          if (next !== current) writeCell(threadId, next);
        };

        const turnChanged = (threadId: string, status: TurnStatus) => {
          const patch = liveThreadListPatchForTurnStatus(status);
          if (patch) {
            threadCache.patchThread(threadId, patch);
            return;
          }
          if (!isTerminalTurnStatus(status)) return;
          threadCache.patchThread(threadId, {
            chatState: { state: "your_turn", reason: null },
          });
        };
        const readApplied = (_threadId: string, read: ThreadSnapshotResponse) => {
          threadCache.upsertThread(read.thread, {
            chatState: read.chatState,
          });
        };
        const observe = (threadId: string, observation: SyncObservation) => {
          switch (observation.kind) {
            case "turn":
              turnChanged(threadId, observation.status);
              break;
            case "read":
              if (observation.applied && !observation.cached)
                readApplied(threadId, observation.read);
              break;
            case "error":
              announceError(observation.error.message || "Thread stream failed");
              break;
            default:
              break;
          }
        };

        return {
          syncedByThread: {},
          pendingCreation: { threadIds: {} },
          streamingThreadId: null,
          streamingProjectId: null,

          findServerTurn(id: string, turnId: string) {
            const cell = readCell(id);
            return cell ? sync.findServerTurn(cell, turnId) : undefined;
          },

          runState(id: string) {
            return cellOf(id).runState.view;
          },

          syncPorts(threadId) {
            return {
              state: { get: () => cellOf(threadId), set: (next) => writeCell(threadId, next) },
              observe: (observation) => observe(threadId, observation),
            };
          },

          setStreamingThreadId(id, projectId = null) {
            set({ streamingThreadId: id, streamingProjectId: id ? projectId : null });
          },

          ensureThread(thread) {
            threadCache.upsertThread(thread);
            if (!readCell(thread.id)) writeCell(thread.id, EMPTY_SYNCED_THREAD);
          },

          ensureOptimisticUserTurn(threadId, recordId, blocks, editOfTurnId) {
            const id = `${OPTIMISTIC_TURN_ID_PREFIX}${recordId}`;
            const synced = cellOf(threadId);
            const existing = synced.optimisticTurns.find((entry) => entry.turn.id === id)?.turn;
            if (existing) return existing;
            const turn = buildOptimisticUserTurn({
              id,
              threadId,
              blocks,
              now: Date.now(),
              prevTurnId: sync.visibleTurns(synced).at(-1)?.id ?? null,
            });
            writeCell(
              threadId,
              editOfTurnId
                ? sync.appendLocalEditTurn(synced, editOfTurnId, turn)
                : sync.appendLocalUserTurn(synced, turn),
            );
            return turn;
          },

          applyThreadSnapshot(threadId, snapshot) {
            const runState = snapshot.liveState.runState;
            let applied = false;
            update(threadId, (synced) => {
              const next = sync.applyRead(synced, {
                turns: snapshot.turns,
                asks: snapshot.asks,
                nextSeq: snapshot.nextSeq,
                runningTurnId: runState.execution?.currentTurnId ?? null,
                runState,
                threadUsage: snapshot.threadUsage,
                hasOlderTurns: snapshot.hasOlderTurns,
                olderCursor: snapshot.olderCursor,
                inherited: snapshot.inherited,
              });
              if (!next) return synced;
              applied = true;
              return next;
            });
            if (applied) readApplied(threadId, snapshot);
          },

          acknowledgeUserTurn(threadId, optimisticTurnId, serverTurnId, snapshotFloorNextSeq) {
            update(threadId, (synced) =>
              sync.acknowledgeAdmission(
                synced,
                optimisticTurnId,
                serverTurnId,
                snapshotFloorNextSeq,
                new Date().toISOString(),
              ),
            );
          },

          removeOptimisticUserTurn(threadId, optimisticTurnId) {
            const before = cellOf(threadId);
            const next = sync.removeLocalUserTurn(before, optimisticTurnId);
            if (next === before) return false;
            writeCell(threadId, next);
            return true;
          },

          prependOlderTurns(threadId, page) {
            update(threadId, (synced) => sync.prependOlderTurns(synced, threadId, page));
          },

          setOlderStatus(threadId, status) {
            update(threadId, (synced) => sync.setOlderStatus(synced, status));
          },

          invalidateThreadSnapshot(threadId) {
            threadCache.invalidateThreadSnapshot(threadId);
          },

          patchOptimisticTurnStatus(threadId, turnId, status, patch) {
            update(threadId, (synced) =>
              sync.patchOptimisticTurnStatus(synced, turnId, status, patch),
            );
          },

          dispatchRunState(threadId, action) {
            update(threadId, (synced) => sync.receiveRunState(synced, action));
          },

          updateAsks(threadId, change) {
            update(threadId, (synced) => sync.updateAsks(synced, change));
          },

          pruneStaleAssistantTurns(threadId) {
            update(threadId, sync.pruneStreamingTail);
          },

          removeTurns(threadId, ids, seq) {
            update(threadId, (synced) => sync.removeTurns(synced, ids, seq));
          },

          markPendingCreation({ threadId }) {
            set((state) => ({
              pendingCreation: {
                threadIds: { ...state.pendingCreation.threadIds, [threadId]: true },
              },
            }));
          },

          clearPendingCreation({ threadId }) {
            set((state) => {
              const threadIds = { ...state.pendingCreation.threadIds };
              if (threadId) delete threadIds[threadId];
              return { pendingCreation: { threadIds } };
            });
          },
        };
      },
      { name: "thread-store", enabled: import.meta.env.DEV },
    ),
  );
}

const ThreadStoreContext = createContext<ThreadStoreApi | null>(null);

function useThreadStoreApi(): ThreadStoreApi {
  const store = useContext(ThreadStoreContext);
  if (!store) {
    throw new Error("useThreadStore must be used within ThreadStoreProvider");
  }
  return store;
}

export function ThreadStoreProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const accountSignal = useOptionalAccountEpochSignal();
  const [store] = useState(() =>
    createThreadStore({
      threadCache: createThreadCache(queryClient, accountSignal ?? undefined),
    }),
  );

  // The QueryClient outlives an account epoch. Retire only account-authorized
  // snapshot Query objects synchronously at close, including inactive threads.
  useLayoutEffect(() => {
    if (!accountSignal) return;
    let retired = false;
    const retireSnapshots = () => {
      if (retired) return;
      retired = true;
      queryClient.removeQueries({
        predicate: ({ queryKey }) =>
          queryKey.length === 3 &&
          queryKey[0] === "threads" &&
          typeof queryKey[1] === "string" &&
          queryKey[2] === "snapshot",
      });
    };
    accountSignal.addEventListener("abort", retireSnapshots, { once: true });
    if (accountSignal.aborted) retireSnapshots();
    return () => {
      accountSignal.removeEventListener("abort", retireSnapshots);
      retireSnapshots();
    };
  }, [accountSignal, queryClient]);

  return <ThreadStoreContext.Provider value={store}>{children}</ThreadStoreContext.Provider>;
}

export function useThreadStore<T>(selector: (state: ThreadStoreSlice) => T): T {
  return useStore(useThreadStoreApi(), selector);
}

export function useRunStateSlice(threadId: string): RunStateSlice {
  return useThreadStore(
    (state) => state.syncedByThread[threadId]?.runState ?? INITIAL_RUN_STATE_SLICE,
  );
}

export function useRunState(threadId: string): RunStateView {
  return useRunStateSlice(threadId).view;
}

const NO_TURNS: Turn[] = [];

export function useThreadAsks(threadId: string): ChatAsks {
  return useThreadStore((state) => state.syncedByThread[threadId]?.asks ?? EMPTY_CHAT_ASKS);
}

export function useOpenAsk(threadId: string): OpenAsk | null {
  const asks = useThreadAsks(threadId);
  const turns = useThreadStore((state) => {
    const cell = state.syncedByThread[threadId];
    return cell ? sync.visibleTurns(cell) : NO_TURNS;
  });
  return useMemo(() => openAsk(asks, turns), [asks, turns]);
}

export function useAskReceipt(threadId: string, turnId: string): AskReceipt | null {
  const asks = useThreadAsks(threadId);
  return useMemo(() => askReceipt(asks, turnId), [asks, turnId]);
}

export function useThreadActions(): ThreadStoreActions {
  return useStore(useThreadStoreApi(), useShallow(selectThreadActions));
}

function readThreadPendingCreation(
  store: ThreadStoreApi,
  threadId: string | null | undefined,
): boolean {
  return isThreadAwaitingCreation(
    getChatSubmissionAccountId() ?? "",
    threadId,
    Boolean(threadId && store.getState().pendingCreation.threadIds[threadId]),
  );
}

export function useIsThreadPendingCreation(threadId: string | null | undefined): boolean {
  const store = useThreadStoreApi();
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubscribeStore = store.subscribe((state, previous) => {
        if (state.pendingCreation !== previous.pendingCreation) listener();
      });
      const unsubscribeJournal = subscribeChatSubmissions(listener);
      return () => {
        unsubscribeStore();
        unsubscribeJournal();
      };
    },
    [store],
  );
  const snapshot = () => readThreadPendingCreation(store, threadId);
  return useSyncExternalStore(subscribe, snapshot, () => false);
}

export function useIsThreadCreated(threadId: string | null | undefined): boolean {
  const pending = useIsThreadPendingCreation(threadId);
  return Boolean(threadId) && !pending;
}

export function useCheckThreadCreated(): (threadId: string | null | undefined) => boolean {
  const store = useThreadStoreApi();
  return useCallback(
    (threadId) => Boolean(threadId) && !readThreadPendingCreation(store, threadId),
    [store],
  );
}
