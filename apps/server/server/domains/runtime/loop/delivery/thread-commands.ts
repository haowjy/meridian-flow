import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import {
  type HandBackRequest,
  type HandBackResponse,
  isTerminalTurnStatus,
  type OrchestratorEvent,
  type SendNowRequest,
  type SendNowResponse,
  type StopRequest,
  type StopResponse,
} from "@meridian/contracts/threads";
import {
  CompactionMetadataCodec,
  isOnActiveLineage,
  type ThreadRepositories,
  threadAsk,
  toIsoString,
} from "../../../threads/index.js";
import {
  decideDeparture,
  decideHandBack,
  decideSendNow,
  decideStop,
  type HandBackScopeFacts,
  handBackFingerprint,
  type StopDecision,
  type StopFacts,
} from "../execution/stop-rule.js";
import { branchBoundCallerTurnId } from "../lifecycle/next-inbox-work.js";
import type { ThreadLock } from "../thread-lock.js";
import type {
  DeliveryLeaseStore,
  DeliveryStore,
  HandBackStore,
  StoredHandBack,
} from "./delivery-ports.js";
import type { ExecutionSettlement } from "./execution-settlement.js";
import { HandBackConflictError, InvalidBranchTargetError } from "./runtime-delivery.js";

export type ThreadCommandPorts = {
  threadLock: ThreadLock;
  handBacks?: HandBackStore;
  inbox: Pick<
    DeliveryStore,
    "answerRunState" | "selectPending" | "publishRunState" | "markRunStateChanged"
  >;
  ack: ExecutionSettlement["ack"];
  leaseStore: Pick<DeliveryLeaseStore, "lockThreadReceipt" | "setAdoptedMessageIds">;
  repos: Pick<ThreadRepositories, "threads" | "turns" | "asks">;
  appendEvents(threadId: ThreadId, events: OrchestratorEvent[]): Promise<unknown>;
  onExecutionCancelled?(threadId: ThreadId, executionId: string): void;
};

export function createThreadCommands(ports: ThreadCommandPorts) {
  const { threadLock, inbox, leaseStore, repos } = ports;
  const requireHandBacks = () => {
    if (!ports.handBacks) throw new Error("Hand-back is not configured for this delivery service");
    return ports.handBacks;
  };
  async function storedHandBack(threadId: ThreadId, stored: StoredHandBack) {
    const handedBack = await requireHandBacks().contentOf(stored.handedBack);
    return {
      handedBack,
      answered: stored.answered,
      gone: stored.gone,
      cancelledExecutionId: stored.cancelledExecutionId,
      runState: await inbox.answerRunState(threadId),
    };
  }
  async function stripFromReceipt(
    threadId: ThreadId,
    retiredIds: readonly string[],
    receipt: readonly string[],
  ) {
    const taken = retiredIds.filter((id) => receipt.includes(id));
    if (taken.length === 0) return;
    const locked = await leaseStore.lockThreadReceipt(threadId);
    if (locked) {
      await leaseStore.setAdoptedMessageIds(
        locked.lease,
        locked.ids.filter((id) => !taken.includes(id)),
      );
    }
  }
  async function cancelUnclaimedQueuedCompactions(
    threadId: ThreadId,
    options?: {
      maxSeq?: number;
      ackAskResolved?: boolean;
      ackTargetChanged?: boolean;
      seenExecutionId?: string | null;
      hasLaterWriterRows?: boolean;
    },
  ) {
    const pending = await inbox.selectPending(threadId);
    const compactControls = pending.filter(
      (row) =>
        row.intent === "control" &&
        row.body.kind === "compact" &&
        (options?.maxSeq === undefined || row.seq <= options.maxSeq),
    );
    const compactControlIds = compactControls.map((row) => row.id);
    const askResolvedIds = options?.ackAskResolved
      ? pending
          .filter((row) => row.intent === "control" && row.body.kind === "ask_resolved")
          .map((row) => row.id)
      : [];
    const targetChangedIds = options?.ackTargetChanged
      ? pending
          .filter(
            (row) =>
              row.intent === "control" &&
              row.body.kind === "target_changed" &&
              (options.maxSeq === undefined ||
                row.seq <= options.maxSeq ||
                (options.seenExecutionId != null &&
                  row.body.fromExecutionId === options.seenExecutionId) ||
                !options.hasLaterWriterRows),
          )
          .map((row) => row.id)
      : [];
    const controlIdsToAck = [...compactControlIds, ...askResolvedIds, ...targetChangedIds];
    if (controlIdsToAck.length > 0) {
      await ports.ack(threadId, controlIdsToAck, null);
    }
    const matchedControlIds = new Set(compactControlIds);
    const laterControlIds = new Set(
      pending
        .filter(
          (row) =>
            row.intent === "control" &&
            row.body.kind === "compact" &&
            options?.maxSeq !== undefined &&
            row.seq > options.maxSeq,
        )
        .map((row) => row.id),
    );
    const queued = await repos.turns.listUnclaimedQueuedCompactions(threadId);
    if (queued.length === 0) return;
    const now = toIsoString(new Date());
    const events: OrchestratorEvent[] = [];
    for (const turn of queued) {
      const meta = CompactionMetadataCodec.safeParse(turn.metadata);
      const controlId = meta.success ? meta.data.controlMessageId : undefined;
      if (
        options?.maxSeq !== undefined &&
        controlId &&
        laterControlIds.has(controlId) &&
        !matchedControlIds.has(controlId)
      ) {
        continue;
      }
      const cancelled = await repos.turns.updateStatus(turn.id, {
        status: "cancelled",
        completedAt: now,
      });
      events.push({ type: "turn.cancelled", turn: cancelled });
    }
    if (events.length > 0) {
      await ports.appendEvents(threadId, events);
    }
  }
  async function departActiveBranch(
    threadId: ThreadId,
    input: {
      requestId: string;
      fingerprint: string;
      recordAlways?: boolean;
      survivingLeafTurnId: TurnId | null;
    },
  ): Promise<{
    handedBackIds: string[];
    suspendedIds: string[];
    cancelledExecutionId: string | null;
  }> {
    const store = requireHandBacks();
    const facts = await store.readFacts(threadId, { kind: "all_pending" });
    const decision = decideDeparture(facts);
    if (input.recordAlways || decision.handBack.length > 0) {
      await store.record(threadId, input.requestId, input.fingerprint, {
        handBack: decision.handBack,
        answered: [],
        gone: [],
        cancelledExecutionId: decision.cancelExecutionId,
      });
    }
    if (decision.suspend.length > 0) {
      await ports.ack(threadId, decision.suspend, null);
    }
    if (decision.handBack.length > 0) {
      await ports.ack(threadId, decision.handBack, { handedBackBy: input.requestId });
      await ports.appendEvents(threadId, [
        {
          type: "messages.handed_back",
          userTurnIds: decision.handBack,
          requestId: input.requestId,
        },
      ]);
    }
    const offPathNotificationIds: string[] = [];
    const pendingForNotifications = await inbox.selectPending(threadId);
    const branchBound = pendingForNotifications.filter(
      (row) => branchBoundCallerTurnId(row) !== null,
    );
    if (branchBound.length > 0) {
      const thread = await repos.threads.findById(threadId);
      if (thread) {
        const survivingThread = { ...thread, activeLeafTurnId: input.survivingLeafTurnId };
        for (const row of branchBound) {
          const callerTurnId = branchBoundCallerTurnId(row);
          if (!callerTurnId) continue;
          const onSurvivingPath = await isOnActiveLineage(
            { threads: repos.threads, turns: repos.turns },
            survivingThread,
            callerTurnId,
          );
          if (!onSurvivingPath) offPathNotificationIds.push(row.id);
        }
      }
    }
    if (offPathNotificationIds.length > 0) {
      await ports.ack(threadId, offPathNotificationIds, null);
    }
    await stripFromReceipt(
      threadId,
      [...decision.handBack, ...decision.suspend, ...offPathNotificationIds],
      facts.receipt,
    );
    if (decision.cancelExecutionId) {
      await store.cancelExecution(threadId, decision.cancelExecutionId);
      ports.onExecutionCancelled?.(threadId, decision.cancelExecutionId);
    }
    await cancelUnclaimedQueuedCompactions(threadId, {
      ackAskResolved: true,
      ackTargetChanged: true,
    });
    const claimedAsks = await repos.asks.cancelLiveAndOwedForThread(threadId);
    if (claimedAsks.length > 0) {
      const now = toIsoString(new Date());
      const askEvents: OrchestratorEvent[] = [];
      for (const { ask, wasLive } of claimedAsks) {
        if (!wasLive) continue;
        const askingTurn = await repos.turns.findById(ask.askingTurnId);
        if (
          askingTurn &&
          (!isTerminalTurnStatus(askingTurn.status) || askingTurn.status === "awaiting_answer")
        ) {
          const cancelledTurn = await repos.turns.updateStatus(askingTurn.id, {
            status: "cancelled",
            completedAt: now,
          });
          askEvents.push({ type: "turn.cancelled", turn: cancelledTurn });
        }
        askEvents.push({ type: "ask.updated", ask: threadAsk(ask) });
      }
      if (askEvents.length > 0) {
        await ports.appendEvents(threadId, askEvents);
      }
    }
    inbox.markRunStateChanged(threadId);
    return {
      handedBackIds: decision.handBack,
      suspendedIds: decision.suspend,
      cancelledExecutionId: decision.cancelExecutionId,
    };
  }
  function handBackRequest(
    threadId: ThreadId,
    input: {
      requestId: string;
      fingerprint: string;
      scope: HandBackScopeFacts;
      decide(facts: StopFacts): StopDecision;
      cancelQueuedCompactsThrough?: number;
      seenExecutionId?: string | null;
    },
  ) {
    return threadLock.withThreadLock(threadId, async () => {
      const store = requireHandBacks();
      const stored = await store.find(threadId, input.requestId);
      if (stored) {
        if (stored.fingerprint !== input.fingerprint)
          throw new HandBackConflictError(input.requestId);
        return { ...(await storedHandBack(threadId, stored)), applied: false };
      }
      const facts = await store.readFacts(threadId, input.scope);
      const decision = input.decide(facts);
      await store.record(threadId, input.requestId, input.fingerprint, {
        ...decision,
        cancelledExecutionId: decision.cancelExecutionId,
      });
      if (decision.suspend.length > 0) {
        await ports.ack(threadId, decision.suspend, null);
      }
      if (decision.handBack.length > 0) {
        await ports.ack(threadId, decision.handBack, { handedBackBy: input.requestId });
        await ports.appendEvents(threadId, [
          {
            type: "messages.handed_back",
            userTurnIds: decision.handBack,
            requestId: input.requestId,
          },
        ]);
      }
      await stripFromReceipt(threadId, [...decision.handBack, ...decision.suspend], facts.receipt);
      if (input.cancelQueuedCompactsThrough !== undefined) {
        const seenScope = input.scope.kind === "seen" ? input.scope : null;
        const hasLaterWriterRows =
          seenScope !== null &&
          facts.rows.some(
            (row) =>
              row.seq > seenScope.seenThrough &&
              !seenScope.mine.includes(row.id) &&
              row.handedBackBy === null,
          );
        await cancelUnclaimedQueuedCompactions(threadId, {
          maxSeq: input.cancelQueuedCompactsThrough,
          ackTargetChanged: true,
          seenExecutionId: input.seenExecutionId,
          hasLaterWriterRows,
        });
      }
      if (decision.cancelExecutionId)
        await store.cancelExecution(threadId, decision.cancelExecutionId);
      const response = await storedHandBack(threadId, {
        fingerprint: input.fingerprint,
        handedBack: decision.handBack,
        answered: decision.answered,
        gone: decision.gone,
        cancelledExecutionId: decision.cancelExecutionId,
      });
      return { ...response, applied: true };
    });
  }

  async function departAndBranch<T>(
    threadId: ThreadId,
    input: {
      requestId: string;
      fingerprint: string;
      recordAlways?: boolean;
      branchParentTurnId: TurnId | null;
      survivingLeafTurnId?: TurnId | null;
      enter: (branchedEvent: (activeLeafTurnId: TurnId | null) => OrchestratorEvent) => Promise<T>;
    },
  ): Promise<{
    handedBack: HandBackResponse["handedBack"];
    cancelledExecutionId: string | null;
    result: T;
  }> {
    const store = requireHandBacks();
    const departed = await departActiveBranch(threadId, {
      requestId: input.requestId,
      fingerprint: input.fingerprint,
      recordAlways: input.recordAlways,
      survivingLeafTurnId:
        input.survivingLeafTurnId !== undefined
          ? input.survivingLeafTurnId
          : input.branchParentTurnId,
    });
    const result = await input.enter((activeLeafTurnId) => ({
      type: "thread.branched",
      activeLeafTurnId,
      branchParentTurnId: input.branchParentTurnId,
    }));
    return {
      handedBack: await store.contentOf(departed.handedBackIds),
      cancelledExecutionId: departed.cancelledExecutionId,
      result,
    };
  }

  return {
    departAndBranch,
    async switchBranch(
      threadId: ThreadId,
      request: { requestId: string; targetTurnId: string },
    ): Promise<{ handedBack: HandBackResponse["handedBack"]; applied: boolean }> {
      return threadLock.withThreadLock(threadId, async () => {
        const store = requireHandBacks();
        const fingerprint = handBackFingerprint({
          kind: "branch",
          targetTurnId: request.targetTurnId,
        });
        const stored = await store.find(threadId, request.requestId);
        if (stored) {
          if (stored.fingerprint !== fingerprint)
            throw new HandBackConflictError(request.requestId);
          return {
            handedBack: await store.contentOf(stored.handedBack),
            applied: false,
          };
        }
        const target = await repos.turns.findById(request.targetTurnId as TurnId);
        if (!target || target.threadId !== threadId) {
          throw new InvalidBranchTargetError(request.targetTurnId);
        }
        const resolvedLeafId = await repos.turns.resolveSubtreeLeaf(threadId, target.id);
        if (!resolvedLeafId) {
          throw new InvalidBranchTargetError(request.targetTurnId);
        }
        const thread = await repos.threads.findById(threadId);
        if (!thread) throw new Error(`Thread not found: ${threadId}`);
        if (resolvedLeafId !== thread.activeLeafTurnId) {
          const { handedBack } = await departAndBranch(threadId, {
            requestId: request.requestId,
            fingerprint,
            recordAlways: true,
            branchParentTurnId: (target.prevTurnId ?? null) as TurnId | null,
            survivingLeafTurnId: resolvedLeafId,
            enter: async (branchedEvent) => {
              await repos.threads.setActiveLeaf(threadId, resolvedLeafId);
              await ports.appendEvents(threadId, [branchedEvent(resolvedLeafId)]);
              await inbox.publishRunState(threadId);
            },
          });
          return { handedBack, applied: true };
        }
        await store.record(threadId, request.requestId, fingerprint, {
          handBack: [],
          answered: [],
          gone: [],
          cancelledExecutionId: null,
        });
        return { handedBack: [], applied: false };
      });
    },
    async handBack(threadId: ThreadId, request: HandBackRequest): Promise<HandBackResponse> {
      const scope: HandBackScopeFacts = { kind: "ids", ids: request.ids };
      const { handedBack, answered, gone, runState } = await handBackRequest(threadId, {
        requestId: request.requestId,
        fingerprint: handBackFingerprint({ kind: "hand_back", scope }),
        scope,
        decide: (facts) => ({ ...decideHandBack(facts, scope, false), cancelExecutionId: null }),
      });
      return { handedBack, answered, gone, runState };
    },
    async stop(
      threadId: ThreadId,
      request: StopRequest,
    ): Promise<{ applied: boolean; response: StopResponse }> {
      const scope: HandBackScopeFacts = {
        kind: "seen",
        seenThrough: request.seenThrough,
        mine: request.mine,
      };
      const { applied, ...result } = await handBackRequest(threadId, {
        requestId: request.requestId,
        fingerprint: handBackFingerprint({
          kind: "stop",
          scope,
          seenExecutionId: request.seenExecutionId,
        }),
        scope,
        decide: (facts) =>
          decideStop(facts, {
            seenThrough: request.seenThrough,
            seenExecutionId: request.seenExecutionId,
            mine: request.mine,
          }),
        cancelQueuedCompactsThrough: request.seenThrough,
        seenExecutionId: request.seenExecutionId,
      });
      return { applied, response: { threadId, ...result } };
    },
    async sendNow(threadId: ThreadId, request: SendNowRequest): Promise<SendNowResponse> {
      return threadLock.withThreadLock(threadId, async () => {
        const store = requireHandBacks();
        const facts = await store.readFacts(threadId, {
          kind: "seen",
          seenThrough: request.seenThrough,
          mine: request.waiting,
        });
        const { cancelExecutionId } = decideSendNow(facts, request);
        if (cancelExecutionId) await store.cancelExecution(threadId, cancelExecutionId);
        return {
          threadId,
          cancelledExecutionId: cancelExecutionId,
          runState: await inbox.answerRunState(threadId),
        };
      });
    },
  };
}
