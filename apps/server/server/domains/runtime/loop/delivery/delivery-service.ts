import { meridianErrorFromSystem } from "@meridian/contracts/errors";
import type { ThreadId, TurnBlockId, TurnId } from "@meridian/contracts/runtime";
import {
  type Block,
  isPendingPlaceholder,
  type JsonValue,
  type OrchestratorEvent,
  type Thread,
  type Turn,
} from "@meridian/contracts/threads";
import type { DetachedWorkTracker } from "../../../../shared/detached-work.js";
import type { NoticePort } from "../../../notices/index.js";
import {
  hasCompletedReplyInLineage,
  isOnActiveLineage,
  nextTurnPosition,
  toIsoString,
  writeTargetSwitchMetadata,
} from "../../../threads/index.js";
import { turnGraph } from "../../../threads/ports/turn-graph.js";
import type { SpawnTranscript } from "../../spawn/spawn-transcript.js";
import { contentForBlockInput, localBlockFromEvent } from "../block-helpers.js";
import { createLocalTurn, currentTurnKind, reservationTurn } from "../controls/local-turn.js";
import { createThreadControls } from "../controls/thread-controls.js";
import { LOOP_RUNNER } from "../controls/thread-setup.js";
import { finalizeExecution } from "../execution/execution-finalizer.js";
import type { HostedHarness } from "../execution/hosted-harness.js";
import { handBackFingerprint } from "../execution/stop-rule.js";
import { latestRowAt } from "../latest-row.js";
import {
  type BoundaryOptions,
  branchBoundCallerTurnId,
  type InboxWorkSelection,
  isAskResolved,
  next,
  prefixRows,
} from "../lifecycle/next-inbox-work.js";
import { preparationFailureError } from "../lifecycle/preparation-failure.js";
import { FLOW_CREDITS_ROUTE, readTurnPayer, withTurnPayer } from "../lifecycle/runner-selection.js";
import { persistAndAppendEvents, persistAndAppendTurnStartEvents } from "../persistence.js";
import type { InboxMessage, InboxWaker, Lease, MessageDraft, RunClaim } from "../ports.js";
import { clientDeliveryText, drainInbox, planMessageTurns } from "../prompt/inbox-context.js";
import { hasReferenceEvidence } from "../prompt/reference-context.js";
import type { WorkContextReader } from "../prompt/work-context.js";
import {
  NoPendingWakeError,
  ReplyRetryUnavailableError,
  WakeRefusedError,
} from "../run-turn-port.js";
import type { HandBackStore } from "./delivery-ports.js";
import { createExecutionSettlement, type ExecutionSettlementDeps } from "./execution-settlement.js";
import {
  type AdoptedBatch,
  type CloseBoundaryInput,
  type DeliveryBoundary,
  type DeliveryBoundarySelection,
  type DeliverySelection,
  type DeliverySelectionFields,
  type DeliveryTransaction,
  type ExternalTurnToolResult,
  LostRunError,
  type ReservationWrite,
  type RunExternalTurnInput,
  type RunStartBoundary,
} from "./runtime-delivery.js";
import { createThreadCommands } from "./thread-commands.js";

const PREPARATION_ATTEMPTS = 3;

export function createRuntimeDelivery(
  deps: ExecutionSettlementDeps & {
    backgroundTasks: DetachedWorkTracker;
    handBacks?: HandBackStore;
    runClaim: Pick<
      RunClaim,
      | "hold"
      | "release"
      | "abandon"
      | "withExclusiveThread"
      | "cancelExecution"
      | "holder"
      | "wakeRefusal"
    >;
    workContext: WorkContextReader;
    notices: NoticePort;
    inboxWaker: InboxWaker;
    scheduleWake(task: () => Promise<void>): void;
    onExecutionCancelled?(threadId: ThreadId, executionId: string): void;
    hostedHarness?: Pick<HostedHarness, "resolveRunner">;
  },
) {
  const { inbox, leaseStore, threadLock } = deps;
  const schedulePostCommit = (task: () => Promise<void>) =>
    deps.schedulePostCommit(() =>
      deps.backgroundTasks.track(Promise.resolve().then(task), "runtime delivery callback"),
    );
  const settlement = createExecutionSettlement({ ...deps, schedulePostCommit });
  const { ack, deliveredBy, endExecution } = settlement;
  type SelectedDelivery<TSelection> = {
    selection: TSelection;
    pendingBatch: InboxMessage[];
    offPathIds: string[];
    requiresLock?: boolean;
    eligibilityKey: string;
  };
  async function selectForPreparation(
    threadId: ThreadId,
    at: "run_start",
  ): Promise<SelectedDelivery<DeliverySelection>>;
  async function selectForPreparation(
    threadId: ThreadId,
    at: "boundary" | "prefix",
    boundary?: { currentTurn?: Pick<Turn, "workId" | "draftId">; completing?: boolean },
  ): Promise<SelectedDelivery<DeliveryBoundarySelection>>;
  async function selectForPreparation(
    threadId: ThreadId,
    at: "run_start" | "boundary" | "prefix",
    boundary?: { currentTurn?: Pick<Turn, "workId" | "draftId">; completing?: boolean },
  ): Promise<SelectedDelivery<DeliverySelection | DeliveryBoundarySelection>> {
    const [{ pendingBatch, boundIds, eligible, offPathIds, eligibilityKey }, notices, thread] =
      await Promise.all([
        eligiblePending(threadId),
        deps.notices.peek(threadId),
        deps.repos.threads.findById(threadId),
      ]);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    const targetChanged = Boolean(
      boundary?.currentTurn &&
        (thread.workId !== boundary.currentTurn.workId ||
          thread.draftId !== boundary.currentTurn.draftId),
    );
    const boundaryOpts: BoundaryOptions | undefined =
      at === "boundary" ? { targetChanged, completing: boundary?.completing } : undefined;
    const nextWork: InboxWorkSelection =
      at === "prefix" ? prefixRows(eligible) : next(eligible, at, boundaryOpts);
    const control = at === "run_start" && nextWork.kind === "control" ? nextWork.control : null;
    const rows = nextWork.kind === "batch" || nextWork.kind === "control" ? nextWork.rows : [];
    const selectedIds = new Set([...rows.map((row) => row.id), ...(control ? [control.id] : [])]);
    const selectionFields = {
      batch: rows,
      deferred: pendingBatch.filter(
        (row) => row.intent === "message" && !boundIds.has(row.id) && !selectedIds.has(row.id),
      ),
      outstanding: pendingBatch.filter(
        (row) => row.intent === "message" && (boundIds.has(row.id) || selectedIds.has(row.id)),
      ),
      notices,
      activeLeafTurnId: thread.activeLeafTurnId,
      thread,
    };
    const selection: DeliverySelection | DeliveryBoundarySelection =
      at === "run_start"
        ? { ...selectionFields, next: nextWork }
        : { ...selectionFields, yieldReply: nextWork.kind === "yield" };
    return { selection, pendingBatch, offPathIds, eligibilityKey };
  }
  async function partitionBranchBoundNotifications(
    threadId: ThreadId,
    messages: readonly InboxMessage[],
  ): Promise<{ onPath: InboxMessage[]; offPathIds: string[] }> {
    const branchBound = messages.filter((m) => branchBoundCallerTurnId(m) !== null);
    if (branchBound.length === 0) return { onPath: [...messages], offPathIds: [] };
    const thread = await deps.repos.threads.findById(threadId);
    if (!thread) return { onPath: [...messages], offPathIds: [] };
    const offPathIds: string[] = [];
    const offPathSet = new Set<string>();
    for (const message of branchBound) {
      const callerTurnId = branchBoundCallerTurnId(message);
      if (!callerTurnId) continue;
      const onPath = await isOnActiveLineage(
        { threads: deps.repos.threads, turns: deps.repos.turns },
        thread,
        callerTurnId,
      );
      if (!onPath) {
        offPathIds.push(message.id);
        offPathSet.add(message.id);
      }
    }
    return {
      onPath: offPathSet.size === 0 ? [...messages] : messages.filter((m) => !offPathSet.has(m.id)),
      offPathIds,
    };
  }
  async function eligiblePending(threadId: ThreadId) {
    const projection = await inbox.readPendingProjection(threadId);
    const pendingBatch = projection.messages;
    const { onPath, offPathIds } = await partitionBranchBoundNotifications(threadId, pendingBatch);
    const boundIds = new Set(projection.run?.messageIds ?? []);
    const continuation = onPath.find(isAskResolved);
    const hasOpenAsk = continuation ? false : projection.hasOpenAsk;
    return {
      pendingBatch,
      boundIds,
      offPathIds,
      eligibilityKey: continuation
        ? `continuation:${continuation.id}`
        : hasOpenAsk
          ? "open"
          : "free",
      eligible: hasOpenAsk
        ? []
        : continuation
          ? onPath.filter((row) => row.id === continuation.id || !boundIds.has(row.id))
          : onPath.filter((row) => !boundIds.has(row.id)),
    };
  }
  async function selectionStillCurrent(
    threadId: ThreadId,
    selected: SelectedDelivery<DeliverySelectionFields>,
  ): Promise<{ current: boolean; thread: Thread }> {
    const [eligibility, thread] = await Promise.all([
      eligiblePending(threadId),
      deps.repos.threads.findById(threadId),
    ]);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    return {
      thread,
      current:
        thread.activeLeafTurnId === selected.selection.activeLeafTurnId &&
        sameInboxBatch(eligibility.pendingBatch, selected.pendingBatch) &&
        eligibility.eligibilityKey === selected.eligibilityKey,
    };
  }

  async function prepareAndCommit<
    TSelection extends DeliverySelection | DeliveryBoundarySelection,
    TPrepared,
    TResult,
  >(input: {
    lease: Lease;
    select: (lockHeld: boolean) => Promise<SelectedDelivery<TSelection>>;
    signal?: AbortSignal;
    prepare: (selection: TSelection) => Promise<TPrepared>;
    hasPreparationFailure: (prepared: TPrepared) => boolean;
    preparedStillCurrent?: (prepared: TPrepared, currentThread: Thread) => Promise<boolean>;
    commit: (
      selection: TSelection,
      prepared: TPrepared,
      receiptIds: readonly string[],
    ) => Promise<TResult>;
  }): Promise<TResult> {
    const { lease } = input;
    const { threadId } = lease;
    return attemptPreparation();

    async function attemptPreparation(): Promise<TResult> {
      for (let attempt = 0; attempt < PREPARATION_ATTEMPTS - 1; attempt += 1) {
        const selected = await input.select(false);
        if (selected.requiresLock) break;
        input.signal?.throwIfAborted();
        const prepared = await input.prepare(selected.selection);
        input.signal?.throwIfAborted();
        const result = await threadLock.withThreadLock(threadId, async () => {
          input.signal?.throwIfAborted();
          const check = await selectionStillCurrent(threadId, selected);
          if (
            !check.current ||
            (input.preparedStillCurrent &&
              !(await input.preparedStillCurrent(prepared, check.thread)))
          )
            return { retry: true as const };
          return { retry: false as const, value: await commitSelected(selected, prepared) };
        });
        if (!result.retry) return result.value;
      }
      return threadLock.withThreadLock(threadId, async () => {
        const selected = await input.select(true);
        input.signal?.throwIfAborted();
        const prepared = await input.prepare(selected.selection);
        input.signal?.throwIfAborted();
        return commitSelected(selected, prepared);
      });
    }

    async function commitSelected(
      selected: SelectedDelivery<TSelection>,
      prepared: TPrepared,
    ): Promise<TResult> {
      const receipt = await leaseStore.lockReceipt(lease);
      if (!receipt) throw new LostRunError(lease);
      if (receipt.cancelRequested)
        throw new DOMException("The operation was aborted", "AbortError");
      if (selected.offPathIds.length > 0) {
        await ack(threadId, selected.offPathIds, null);
      }
      const result = await input.commit(selected.selection, prepared, receipt.ids);
      if (!input.hasPreparationFailure(prepared)) {
        await deps.notices.consume(selected.selection.notices.map(({ id }) => id));
      }
      return result;
    }
  }
  const enqueue = async ({ sender, ...draft }: MessageDraft) => {
    if (sender) {
      const refusal = await deps.runClaim.wakeRefusal({ sender, receiver: draft.threadId });
      if (refusal) throw new WakeRefusedError(refusal, draft.threadId);
    }
    const message = await inbox.enqueue(draft);
    if (draft.intent === "message" || draft.intent === "control")
      deps.scheduleWake(() => deps.inboxWaker.wake(draft.threadId));
    return message;
  };
  async function materializePrefix(threadId: ThreadId) {
    const selected = await selectForPreparation(threadId, "prefix");
    if (selected.offPathIds.length > 0) {
      await ack(threadId, selected.offPathIds, null);
    }
    const { selection } = selected;
    const leaf = selection.activeLeafTurnId;
    const [turns, leafTurn] = await Promise.all([
      Promise.all(
        selection.batch.map((message) => turnGraph(deps.repos.turns).findById(message.id)),
      ),
      leaf ? turnGraph(deps.repos.turns).findById(leaf) : null,
    ]);
    if (leaf && !leafTurn) throw new Error(`Missing causal turn: ${leaf}`);
    const plan = planMessageTurns({
      threadId,
      batch: selection.batch,
      prevTurnId: leaf,
      prevTurnPosition: leafTurn?.position ?? null,
      knownTurnIds: new Set(turns.flatMap((turn) => (turn ? [turn.id] : []))),
    });
    if (plan.events.length > 0) {
      await persistAndAppendTurnStartEvents(deps, threadId, leaf, leaf, async () => ({
        result: undefined,
        events: plan.events,
      }));
    }
  }
  async function selectRunStart(threadId: ThreadId, retryOf: TurnId | undefined) {
    const selected = await selectForPreparation(threadId, "run_start");
    await assertRetryLeaf(threadId, selected.selection.activeLeafTurnId, retryOf);
    return selected;
  }
  async function assertRetryLeaf(threadId: ThreadId, leaf: TurnId | null, retryOf?: TurnId) {
    if (!retryOf) return;
    const { latest } = await latestRowAt(deps.repos.turns, leaf);
    if (latest?.id !== retryOf) throw new ReplyRetryUnavailableError(threadId);
  }
  type PreparedAdoption<TCurrent> = {
    kind: "adopt";
    batch: InboxMessage[];
    expectedLeaf: TurnId | null;
    expectedLeafPosition: number | null;
    drain: Awaited<ReturnType<typeof drainInbox>>;
    prepared: Awaited<ReturnType<DeliveryBoundary["prepareNextContext"]>>;
    runnerKind?: Turn["runnerKind"];
    split: boolean;
    preparationFailure?: unknown;
    preparedCurrent?: TCurrent;
    selection: DeliveryBoundarySelection;
  };

  async function prepareAdoption<TCurrent>(
    input: DeliveryBoundary<TCurrent>,
    selection: DeliveryBoundarySelection,
  ): Promise<PreparedAdoption<TCurrent>> {
    const { lease } = input;
    const batch = selection.batch;
    const threadId = lease.threadId;
    const committed: InboxMessage[] = [];
    const expectedLeaf = selection.activeLeafTurnId as TurnId | null;
    const expectedLeafTurn = expectedLeaf
      ? await turnGraph(deps.repos.turns).findById(expectedLeaf)
      : null;
    if (expectedLeaf && !expectedLeafTurn) throw new Error(`Missing causal turn: ${expectedLeaf}`);
    let leaf: TurnId | null = expectedLeaf;
    while (leaf && !input.knownTurnIds.has(leaf)) {
      const turn = await turnGraph(deps.repos.turns).findById(leaf);
      if (!turn) throw new Error(`Missing causal turn: ${leaf}`);
      if (isPendingPlaceholder(turn))
        throw new Error("Unexpected pending placeholder in adoption tail");
      const message = batch.find((entry) => entry.id === turn.id);
      if (message) committed.unshift(message);
      leaf = (turn.prevTurnId as TurnId | null | undefined) ?? null;
    }
    const committedIds = new Set(committed.map((message) => message.id));
    const orderedBatch = [
      ...committed,
      ...batch.filter((message) => !committedIds.has(message.id)),
    ];
    const split = orderedBatch.some(
      (message) => message.intent === "message" && !input.knownTurnIds.has(message.id),
    );
    let drain: Awaited<ReturnType<typeof drainInbox>>;
    let prepared: Awaited<ReturnType<DeliveryBoundary["prepareNextContext"]>>;
    let runnerKind: Turn["runnerKind"] | undefined;
    let preparationFailure: unknown;
    let preparedCurrent: TCurrent | undefined;
    try {
      preparedCurrent = await input.prepareCurrent?.();
      drain = await drainInbox({
        ...input,
        persistence: deps,
        notices: selection.notices,
        threadId,
        batch: orderedBatch,
      });
      prepared = await input.prepareNextContext(drain, preparedCurrent, {
        ...selection,
        continueTask: input.continueTask,
      });
      if (prepared.context) {
        runnerKind =
          deps.hostedHarness?.resolveRunner({
            threadKind: prepared.context.thread.kind,
            turnRole: prepared.compaction?.kind === "compact" ? "compaction" : "assistant",
            route: prepared.route ?? FLOW_CREDITS_ROUTE,
          }) ?? LOOP_RUNNER;
      }
      preparationFailure = prepared.successorFailure;
    } catch (error) {
      if (input.signal?.aborted) throw error;
      preparationFailure = error;
      drain = await drainInbox({
        persistence: deps,
        notices: [],
        threadId,
        batch: orderedBatch,
        knownTurnIds: input.knownTurnIds,
        expectedLeafTurnId: expectedLeaf,
      });
      prepared = { events: [], turns: [], blocks: [], requiresSplit: false };
    }
    return {
      kind: "adopt",
      batch: orderedBatch,
      selection,
      preparedCurrent,
      expectedLeaf,
      expectedLeafPosition: expectedLeafTurn?.position ?? null,
      drain,
      prepared,
      runnerKind,
      split:
        input.retarget ||
        input.current.kind === "placeholder" ||
        prepared.compaction?.kind === "compact" ||
        !!preparationFailure ||
        split ||
        drain.events.length > 0 ||
        prepared.requiresSplit,
      ...(preparationFailure === undefined ? {} : { preparationFailure }),
    };
  }

  async function commitReservation(
    lease: Lease,
    expectedLeaf: TurnId | null,
    reservation: ReservationWrite &
      (
        | {
            kind: "start";
            expectedForgetting?: import("../lifecycle/forget-failed-attempt.js").ForgettingDecision;
            persistPromptBake?: () => Promise<void>;
            claimExistingTurn?: () => Promise<void>;
            admit?: () => Promise<void>;
            controlIds: string[];
          }
        | {
            kind: "successor";
            recordEvidence: () => Promise<void>;
            admit: () => Promise<boolean | undefined>;
          }
      ),
  ): Promise<boolean | undefined> {
    const bind = () =>
      leaseStore.bindTurn(lease, reservation.turnId, reservation.messageIds, reservation.turnKind);
    let admitted: boolean | undefined;
    await persistAndAppendTurnStartEvents(
      deps,
      lease.threadId,
      expectedLeaf,
      expectedLeaf,
      async () => {
        if (reservation.kind === "start") {
          await reservation.persistPromptBake?.();
          await reservation.claimExistingTurn?.();
        }
        return { result: undefined, events: reservation.events };
      },
      reservation.kind === "start"
        ? {
            expectedForgetting: reservation.expectedForgetting,
            afterEvents: reservation.admit,
          }
        : {
            afterEvents: async () => {
              await reservation.recordEvidence();
              await bind();
              admitted = await reservation.admit();
            },
          },
    );
    if (reservation.kind === "start") {
      await ack(lease.threadId, reservation.controlIds);
      await bind();
    }
    return admitted;
  }

  async function commitAdoption<TCurrent>(
    input: DeliveryBoundary<TCurrent>,
    adoption: PreparedAdoption<TCurrent>,
    receiptIds: readonly string[],
  ): Promise<AdoptedBatch<TCurrent>> {
    const { lease, currentTurn } = input;
    const threadId = lease.threadId;
    const {
      expectedLeaf,
      expectedLeafPosition,
      drain,
      prepared,
      split,
      batch,
      preparationFailure,
    } = adoption;
    const turns = [...drain.turns, ...prepared.turns];
    const blocks = [...drain.blocks, ...prepared.blocks];
    const events = [...drain.events, ...prepared.events];
    let next = currentTurn;
    let completed: typeof currentTurn | undefined;
    const compaction = prepared.compaction?.kind === "compact" ? prepared.compaction : undefined;
    const recordEvidence = async (turnId: TurnId) => {
      if (!drain.evidence || !hasReferenceEvidence(drain.evidence)) return;
      if (!input.recordEvidence)
        throw new Error("Adopted reference reads have no evidence recorder");
      await input.recordEvidence(turnId, drain.evidence);
    };

    drain.ackIds = [...new Set([...receiptIds, ...drain.ackIds])];
    let terminal = false;
    let executionSelector: TurnId | undefined;
    let completedBlocks: Block[] = [];
    if (split) {
      if (input.current.kind === "placeholder") {
        const placeholder = await input.current.complete(
          adoption.preparedCurrent,
          prepared.successorFailure === undefined ? preparationFailure : undefined,
        );
        completed = placeholder.turn;
        completedBlocks = placeholder.blocks;
      } else {
        completed = {
          ...currentTurn,
          status: "complete" as const,
          finishReason: "end_turn" as const,
          completedAt: new Date().toISOString(),
        };
      }
      terminal =
        input.current.kind === "placeholder" &&
        !input.continueTask &&
        !compaction &&
        !adoption.selection.outstanding.length;
      if (terminal) {
        await persistAndAppendTurnStartEvents(
          deps,
          threadId,
          expectedLeaf,
          expectedLeaf,
          async () => ({
            result: undefined,
            events: [
              ...(input.current.kind === "assistant"
                ? [{ type: "turn.completed" as const, turn: completed ?? currentTurn }]
                : []),
              ...events,
            ],
          }),
          { afterEvents: () => recordEvidence(currentTurn.id) },
        );
        await ack(threadId, drain.ackIds, deliveredBy(currentTurn));
        drain.ackIds = [];
        await endExecution(lease);
        next = completed;
      } else {
        const leaf = turns.at(-1)?.id ?? expectedLeaf ?? currentTurn.id;
        next = reservationTurn(
          {
            ...(input.preferredSuccessorTurnId && !compaction
              ? { id: input.preferredSuccessorTurnId }
              : {}),
            threadId,
            position: nextTurnPosition(
              turns.at(-1) ??
                (expectedLeafPosition === null ? null : { position: expectedLeafPosition }),
            ),
            prevTurnId: leaf,
            runnerKind: adoption.runnerKind,
            workId: (input.retarget ? adoption.selection.thread : currentTurn).workId,
            draftId: (input.retarget ? adoption.selection.thread : currentTurn).draftId,
            identity: {
              executionId: lease.executionId,
              reservedForUserTurnIds: [
                ...new Set([
                  ...(input.carriedReservedForUserTurnIds ?? []),
                  ...adoption.selection.outstanding.map(({ id }) => id),
                ]),
              ],
            },
          },
          compaction,
        );
        const nextPayer = prepared.payer ?? readTurnPayer(currentTurn);
        if (nextPayer) {
          next.metadata = withTurnPayer(next.metadata, nextPayer);
        }
        const admitted = await commitReservation(lease, expectedLeaf, {
          kind: "successor",
          turnId: next.id,
          turnKind: currentTurnKind(next),
          messageIds: drain.ackIds,
          events: [
            ...(input.current.kind === "assistant"
              ? [{ type: "turn.completed" as const, turn: completed }]
              : []),
            ...events,
            { type: "turn.created", turn: next },
          ],
          recordEvidence: () => recordEvidence(next.id),
          admit: async () => {
            if (adoption.selection.outstanding.length > 0)
              return input.admit?.(next, adoption.selection.outstanding);
          },
        });
        if (admitted) executionSelector = next.id;
      }
      if (input.current.kind === "assistant") await deps.repos.threads.updateCost(threadId, "0", 1);
    } else if (events.length > 0) {
      await persistAndAppendEvents(deps, threadId, async () => ({ result: undefined, events }), {
        afterEvents: () => recordEvidence(currentTurn.id),
      });
    }

    if (
      !split &&
      batch.length > 0 &&
      !(await leaseStore.setAdoptedMessageIds(lease, drain.ackIds))
    ) {
      throw new Error("Cannot adopt inbox batch after losing live run lease");
    }
    if (input.current.kind === "placeholder" && !terminal && preparationFailure !== undefined) {
      const error = preparationFailureError(
        preparationFailure instanceof Error
          ? preparationFailure
          : new Error(String(preparationFailure)),
      );
      const completion = await finalizeExecution(deps, {
        threadId,
        turnId: next.id,
        cause: {
          kind: "failed",
          reason: error.code,
          error,
        },
      });
      next = completion.turn;
      await ack(threadId, drain.ackIds, deliveredBy(next));
      await endExecution(lease);
      terminal = true;
    }
    drain.turns = turns;
    drain.blocks = blocks;
    return {
      drain,
      preparedCurrent: adoption.preparedCurrent,
      ...(!terminal && preparationFailure === undefined ? { context: prepared.context } : {}),
      ...(!terminal && preparationFailure === undefined && prepared.payer
        ? { payer: prepared.payer }
        : {}),
      next,
      split,
      terminal,
      executionSelector,
      completed,
      completedBlocks,
      compaction,
      ...(preparationFailure === undefined ? {} : { preparationFailure }),
    };
  }

  type PreparedYield<TCurrent> = {
    kind: "yield";
    preparedCurrent?: TCurrent;
    currentFailure?: unknown;
  };

  async function prepareYield<TCurrent>(
    input: DeliveryBoundary<TCurrent>,
  ): Promise<PreparedYield<TCurrent>> {
    if (input.current.kind === "assistant") return { kind: "yield" };
    try {
      return { kind: "yield", preparedCurrent: await input.prepareCurrent?.() };
    } catch (error) {
      if (input.signal?.aborted) throw error;
      return { kind: "yield", currentFailure: error };
    }
  }

  async function commitYield<TCurrent>(
    input: DeliveryBoundary<TCurrent>,
    prepared: PreparedYield<TCurrent>,
  ): Promise<AdoptedBatch<TCurrent>> {
    const drain = { turns: [], blocks: [], events: [], ackIds: [] };
    if (input.current.kind === "assistant")
      return { drain, next: input.currentTurn, split: false, yielded: true };
    const { turn: completed, blocks: completedBlocks } = await input.current.complete(
      prepared.preparedCurrent,
      prepared.currentFailure,
    );
    await endExecution(input.lease);
    return {
      drain,
      next: completed,
      completed,
      completedBlocks,
      split: true,
      terminal: true,
      yielded: true,
      preparedCurrent: prepared.preparedCurrent,
    };
  }

  async function continueBoundary<TCurrent>(
    input: DeliveryBoundary<TCurrent>,
  ): Promise<AdoptedBatch<TCurrent>> {
    return prepareAndCommit({
      lease: input.lease,
      select: () =>
        selectForPreparation(input.lease.threadId, "boundary", {
          ...(input.retarget ? {} : { currentTurn: input.currentTurn }),
          completing: input.completing,
        }),
      signal: input.signal,
      prepare: (selection): Promise<PreparedAdoption<TCurrent> | PreparedYield<TCurrent>> =>
        selection.yieldReply ? prepareYield(input) : prepareAdoption(input, selection),
      hasPreparationFailure: (prepared) =>
        prepared.kind === "yield" || prepared.preparationFailure !== undefined,
      commit: async (_selection, prepared, receiptIds) =>
        prepared.kind === "yield"
          ? commitYield(input, prepared)
          : commitAdoption(input, prepared, receiptIds),
    });
  }

  async function startBoundary<T>(input: RunStartBoundary<T>): Promise<T> {
    const { lease } = input;
    const result = await prepareAndCommit({
      lease,
      select: () => selectRunStart(lease.threadId, input.retryOf),
      signal: input.signal,
      prepare: input.prepare,
      preparedStillCurrent: async (prepared, currentThread) =>
        !prepared ||
        "retire" in prepared ||
        ((await prepared.setupStillCurrent?.(currentThread)) ?? true),
      hasPreparationFailure: (prepared) =>
        !prepared || "retire" in prepared || prepared.preparationFailure !== undefined,
      commit: async (selection, prepared) => {
        if (!prepared) return null;
        if ("retire" in prepared) {
          await ack(lease.threadId, [...prepared.retire]);
          return null;
        }
        const controlIds = prepared.completedControlIds ?? [];
        await commitReservation(lease, selection.activeLeafTurnId, {
          ...prepared,
          kind: "start",
          controlIds,
          messageIds: prepared.messageIds.filter((id) => !controlIds.includes(id)),
        });
        await inbox.setBlockedReason(lease.threadId, null);
        return { value: prepared.value };
      },
    });
    if (!result) throw new NoPendingWakeError(lease.threadId);
    return result.value;
  }

  function advanceBoundary<T>(input: RunStartBoundary<T>): Promise<T>;
  function advanceBoundary<TCurrent = undefined>(
    input: DeliveryBoundary<TCurrent>,
  ): Promise<AdoptedBatch<TCurrent>>;
  function advanceBoundary<T, TCurrent>(
    input: RunStartBoundary<T> | DeliveryBoundary<TCurrent>,
  ): Promise<T | AdoptedBatch<TCurrent>> {
    return input.currentTurn === null ? startBoundary(input) : continueBoundary(input);
  }

  const { departAndBranch, ...publicCommands } = createThreadCommands({
    threadLock,
    handBacks: deps.handBacks,
    inbox,
    ack,
    leaseStore,
    repos: deps.repos,
    appendEvents: (threadId, events) => deps.eventWriter.appendEvents(threadId, events),
    onExecutionCancelled: deps.onExecutionCancelled
      ? (threadId, executionId) =>
          schedulePostCommit(async () => {
            deps.onExecutionCancelled?.(threadId, executionId);
          })
      : undefined,
  });

  const EXTERNAL_CLAIM_WAIT_MS = 30_000;

  async function acquireRunClaim(threadId: ThreadId, signal?: AbortSignal) {
    const deadline = Date.now() + EXTERNAL_CLAIM_WAIT_MS;
    let delayMs = 25;
    for (;;) {
      signal?.throwIfAborted();
      const claim = await deps.runClaim.hold(threadId);
      if (claim) return claim;
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for thread run claim: ${threadId}`);
      }
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, delayMs);
        const onAbort = () => {
          clearTimeout(timer);
          reject(signal?.reason ?? new DOMException("The operation was aborted", "AbortError"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      delayMs = Math.min(delayMs * 2, 100);
    }
  }

  async function findLatestAssistantTurn(leaf: TurnId | null): Promise<Turn | null> {
    const graph = turnGraph(deps.repos.turns);
    const seen = new Set<string>();
    let current = leaf ? await graph.findById(leaf) : null;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (current.role === "assistant" && current.forgottenBy == null) return current;
      current = current.prevTurnId ? await graph.findById(current.prevTurnId as TurnId) : null;
    }
    return null;
  }

  async function runExternalTurn<TResult extends ExternalTurnToolResult>(
    input: RunExternalTurnInput<TResult>,
  ): Promise<{ turn: Turn; result: TResult; toolResultBlockId: TurnBlockId }> {
    const { threadId } = input;
    const claim = await acquireRunClaim(threadId, input.signal);
    try {
      const { thread, createdTurn, toolUseBlock } = await threadLock.withThreadLock(
        threadId,
        async () => {
          const liveThread = await deps.repos.threads.findById(threadId);
          if (!liveThread) throw new Error(`Thread not found: ${threadId}`);
          const leaf = liveThread.activeLeafTurnId as TurnId | null;
          const leafTurn = leaf ? await turnGraph(deps.repos.turns).findById(leaf) : null;
          if (leaf && !leafTurn) throw new Error(`Missing causal turn: ${leaf}`);
          const lastAssistant = await findLatestAssistantTurn(leaf);
          let createdDivider: Turn | null = null;
          let prevTurn: Turn | null = leafTurn;
          if (lastAssistant && lastAssistant.draftId !== liveThread.draftId) {
            const binding = liveThread.draftId
              ? await deps.workContext.readBinding(
                  threadId,
                  liveThread.workId
                    ? { workId: liveThread.workId, draftId: liveThread.draftId }
                    : undefined,
                )
              : null;
            const localDivider = createLocalTurn({
              threadId,
              position: nextTurnPosition(prevTurn),
              prevTurnId: prevTurn?.id ?? null,
              role: "system",
              origin: "system",
              status: "complete",
              metadata: writeTargetSwitchMetadata({
                draftId: liveThread.draftId,
                draftLabel: binding?.draftLabel ?? null,
              }),
            });
            createdDivider = await deps.repos.turns.create({
              id: localDivider.id,
              threadId: localDivider.threadId,
              createdAt: localDivider.createdAt,
              prevTurnId: localDivider.prevTurnId,
              role: localDivider.role,
              origin: localDivider.origin,
              status: localDivider.status,
              completedAt: localDivider.createdAt,
              metadata: localDivider.metadata,
            });
            prevTurn = createdDivider;
          }
          const pendingTurn = createLocalTurn({
            threadId,
            position: nextTurnPosition(prevTurn),
            prevTurnId: prevTurn?.id ?? null,
            role: "assistant",
            origin: "assistant",
            runnerKind: "mcp",
            workId: liveThread.workId,
            draftId: liveThread.draftId,
            status: "pending",
            metadata: input.metadata ?? null,
          });
          // No createdAt: the row takes database time, which the wake fence compares against.
          const inserted = await deps.repos.turns.create({
            id: pendingTurn.id,
            threadId: pendingTurn.threadId,
            prevTurnId: pendingTurn.prevTurnId,
            role: pendingTurn.role,
            origin: pendingTurn.origin,
            runnerKind: pendingTurn.runnerKind,
            workId: pendingTurn.workId,
            draftId: pendingTurn.draftId,
            status: pendingTurn.status,
            metadata: pendingTurn.metadata,
          });
          const toolUse = contentForBlockInput({
            turnId: inserted.id,
            responseId: null,
            blockType: "tool_use",
            sequence: 0,
            content: {
              toolCallId: input.toolCall.id,
              toolName: input.toolCall.name,
              input: input.toolCall.arguments as JsonValue,
            },
            status: "complete",
          });
          await persistAndAppendEvents(deps, threadId, async () => ({
            result: undefined,
            events: [
              ...(createdDivider ? [{ type: "turn.created" as const, turn: createdDivider }] : []),
              { type: "turn.created", turn: { ...inserted, blocks: [] } },
              { type: "block.upserted", block: toolUse },
            ],
          }));
          return {
            thread: liveThread,
            createdTurn: inserted,
            toolUseBlock: localBlockFromEvent(toolUse),
          };
        },
      );

      // The chat lock, not the run claim, is what serializes card writes against the report
      // publisher and lineage cancellation, as storeUnderLease does for a Flow run.
      const transcript: SpawnTranscript = {
        persistence: deps,
        threadId,
        turnId: createdTurn.id,
        blockSeqRef: { value: 1 },
        allBlocks: [toolUseBlock],
        store: (persist) => threadLock.withThreadLock(threadId, persist),
      };

      let toolResult: TResult | undefined;
      let toolResultBlockId: TurnBlockId | undefined;
      let executionError: unknown;
      let hasError = false;
      try {
        toolResult = await input.execute({ thread, turn: createdTurn, transcript });
      } catch (error) {
        hasError = true;
        executionError = error;
      } finally {
        // Settle without request abort signal so edits that finished after client disconnect still record.
        const completedAt = toIsoString(new Date());
        const errorMessage = hasError
          ? executionError instanceof Error
            ? executionError.message
            : String(executionError)
          : null;
        const completedTurn: Turn = {
          ...createdTurn,
          status: hasError ? "error" : "complete",
          finishReason: hasError ? "error" : "end_turn",
          error: errorMessage,
          completedAt,
        };
        await transcript.store(() =>
          persistAndAppendEvents(deps, threadId, async () => {
            const toolResultBlock = toolResult
              ? contentForBlockInput({
                  ...(toolResult.blockId ? { id: toolResult.blockId } : {}),
                  turnId: createdTurn.id,
                  responseId: null,
                  blockType: "tool_result",
                  sequence: transcript.blockSeqRef.value++,
                  content: {
                    toolCallId: input.toolCall.id,
                    content: toolResult.content,
                    ...(toolResult.result !== undefined ? { result: toolResult.result } : {}),
                    ...(toolResult.isError !== undefined ? { isError: toolResult.isError } : {}),
                    ...(toolResult.metadata ? { metadata: toolResult.metadata } : {}),
                  },
                  status: "complete",
                })
              : null;
            toolResultBlockId = toolResultBlock?.id as TurnBlockId | undefined;
            await deps.repos.threads.updateCost(threadId, "0", 1);
            return {
              result: completedTurn,
              events: [
                ...(toolResultBlock
                  ? [{ type: "block.upserted" as const, block: toolResultBlock }]
                  : []),
                hasError
                  ? {
                      type: "turn.error" as const,
                      turn: completedTurn,
                      error: meridianErrorFromSystem(
                        "execution_error",
                        errorMessage ?? "External tool execution failed",
                      ),
                    }
                  : { type: "turn.completed" as const, turn: completedTurn },
              ],
            };
          }),
        );
      }

      if (hasError) throw executionError;
      return {
        turn: (await deps.repos.turns.findById(createdTurn.id)) ?? createdTurn,
        result: toolResult as TResult,
        toolResultBlockId: toolResultBlockId as TurnBlockId,
      };
    } finally {
      await claim.release();
    }
  }

  async function deliverToClient(threadId: ThreadId): Promise<string | null> {
    return threadLock.withThreadLock(threadId, async () => {
      const [{ eligible, offPathIds }, notices, thread] = await Promise.all([
        eligiblePending(threadId),
        deps.notices.peek(threadId),
        deps.repos.threads.findById(threadId),
      ]);
      if (!thread) throw new Error(`Thread not found: ${threadId}`);
      await ack(threadId, offPathIds, null);
      // drainInbox acknowledges its whole batch; a control row would be retired without a turn.
      const batch = eligible.filter((message) => message.intent !== "control");
      if (batch.length === 0 && notices.length === 0) return null;
      const leaf = thread.activeLeafTurnId as TurnId | null;
      const drain = await drainInbox({
        persistence: deps,
        batch,
        notices,
        threadId,
        knownTurnIds: new Set(),
        expectedLeafTurnId: leaf,
      });
      if (drain.events.length > 0) {
        await persistAndAppendTurnStartEvents(deps, threadId, leaf, leaf, async () => ({
          result: undefined,
          events: drain.events,
        }));
      }
      await ack(threadId, drain.ackIds, null);
      await deps.notices.consume(notices.map(({ id }) => id));
      return clientDeliveryText(batch, notices) || null;
    });
  }

  return {
    ...createThreadControls({
      withThreadLock: threadLock.withThreadLock,
      findMessage: inbox.findMessage,
      enqueue,
      findControlTurn: (id, controlId) => deps.repos.turns.findByControlId(id, controlId),
      findTurn: (turnId) => deps.repos.turns.findById(turnId),
      async createAnchoredCompaction({ threadId, controlId, targetTurn, instructions }) {
        const prevTurnId = (targetTurn.prevTurnId ?? null) as TurnId | null;
        const newTurn = createLocalTurn({
          threadId,
          position: 1,
          prevTurnId,
          role: "compaction",
          origin: "system",
          status: "pending",
          executionId: null,
          metadata: {
            trigger: "manual",
            controlMessageId: controlId,
            ...(instructions ? { instructions } : {}),
          },
        });
        const { handedBack } = await departAndBranch(threadId, {
          requestId: controlId,
          fingerprint: handBackFingerprint({
            kind: "edit_departure",
            targetTurnId: targetTurn.id,
          }),
          branchParentTurnId: prevTurnId,
          enter: async (branchedEvent) => {
            await persistAndAppendEvents(deps, threadId, async () => ({
              result: undefined,
              events: [branchedEvent(newTurn.id), { type: "turn.created" as const, turn: newTurn }],
            }));
            inbox.markRunStateChanged(threadId);
          },
        });
        return { turn: newTurn, handedBack };
      },
      async cancelQueuedCompaction(threadId, turn) {
        const cancelled = await deps.repos.turns.updateStatus(turn.id, {
          status: "cancelled",
          completedAt: toIsoString(new Date()),
        });
        await deps.eventWriter.appendEvents(threadId, [
          { type: "turn.cancelled", turn: cancelled },
        ]);
        inbox.markRunStateChanged(threadId);
      },
      async handedBackForRequest(threadId, requestId) {
        if (!deps.handBacks) return [];
        const stored = await deps.handBacks.find(threadId, requestId);
        return stored ? deps.handBacks.contentOf(stored.handedBack) : [];
      },
      answerRunState: inbox.answerRunState,
      acknowledge: (id, controlIds) => ack(id, controlIds),
      hasCompletedReply: (id) => hasCompletedReplyInLineage(deps.repos, id),
    }),
    retireOrphanedReply: settlement.retireOrphanedReply,
    clearOrphanedTurn: settlement.clearOrphanedTurn,
    settleStaleExecution: settlement.settleStaleExecution,
    releaseExecution: settlement.releaseExecution,
    blockForUsage: settlement.blockForUsage,
    selectPending: inbox.selectPending,
    findMessage: inbox.findMessage,
    readPendingProjection: inbox.readPendingProjection,
    pendingMessageThreads: inbox.pendingMessageThreads,
    pendingCreditBlockedThreadsForUser: inbox.pendingCreditBlockedThreadsForUser,
    enqueue: (draft: MessageDraft) =>
      threadLock.withThreadLock(draft.threadId, () => enqueue(draft)),
    answerRunState: (threadId: ThreadId) =>
      threadLock.withThreadLock(threadId, () => inbox.answerRunState(threadId)),
    ...publicCommands,
    withThreadLock: <T>(threadId: ThreadId, operation: (tx: DeliveryTransaction) => Promise<T>) =>
      threadLock.withThreadLock(threadId, () =>
        operation({
          materializePrefix: () => materializePrefix(threadId),
          publishRunState: () => inbox.publishRunState(threadId),
          departAndBranch: (input) =>
            departAndBranch(threadId, {
              requestId: input.requestId,
              fingerprint: handBackFingerprint({
                kind: "edit_departure",
                targetTurnId: input.targetTurnId,
              }),
              branchParentTurnId: input.branchParentTurnId,
              enter: input.enter,
            }),
          async acknowledge(ids) {
            await ack(threadId, ids);
          },
          lockOwnedLease(lease) {
            if (lease.threadId !== threadId)
              throw new Error("Scoped delivery cannot lock another thread's lease");
            return leaseStore.lockReceipt(lease);
          },
          enqueue(draft) {
            if (draft.threadId !== threadId)
              throw new Error("Scoped delivery cannot enqueue another thread");
            return enqueue(draft);
          },
        }),
      ),
    advanceBoundary,
    runExternalTurn,
    deliverToClient,
    ackWithResponse: settlement.ackWithResponse,
    storeUnderLease: settlement.storeUnderLease,
    close: async (input: CloseBoundaryInput) => {
      const threadId = input.lease.threadId;
      return threadLock.withThreadLock(threadId, async () => {
        const receipt = await leaseStore.lockReceipt(input.lease);
        const cause = settlement.closeCause(input, receipt);
        if (input.continueOnPending && cause.kind === "success") {
          const { selection } = await selectForPreparation(threadId, "boundary", {
            currentTurn: input.currentTurn,
            completing: true,
          });
          if (selection.batch.some((message) => message.intent === "message")) {
            return { kind: "continue" as const };
          }
        }
        await input.settleSummaryResponses?.();
        const completion = await settlement.settleTerminal(
          input.lease,
          input.turnId,
          cause,
          receipt,
        );
        return { kind: "completed" as const, completion };
      });
    },
  };
}

function sameInboxBatch(left: readonly InboxMessage[], right: readonly InboxMessage[]): boolean {
  return (
    left.length === right.length && left.every((message, index) => message.id === right[index]?.id)
  );
}
