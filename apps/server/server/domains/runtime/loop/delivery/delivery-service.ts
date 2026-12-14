import type { ThreadId, TurnId, WorkId } from "@meridian/contracts/runtime";
import {
  type Block,
  isPendingPlaceholder,
  type Thread,
  type Turn,
} from "@meridian/contracts/threads";
import type { RunnerKind } from "@meridian-flow/runtime/loop";
import type { DetachedWorkTracker } from "../../../../shared/detached-work.js";
import type { NoticePort } from "../../../notices/index.js";
import {
  hasCompletedReplyInLineage,
  isOnActiveLineage,
  nextTurnPosition,
  SystemUpdateMetadataCodec,
  toIsoString,
} from "../../../threads/index.js";
import { turnGraph } from "../../../threads/ports/turn-graph.js";
import { finalizeExecution } from "../execution-finalizer.js";
import { drainInbox, planMessageTurns } from "../inbox-context.js";
import { latestRowAt } from "../latest-row.js";
import { createLocalTurn, currentTurnKind, reservationTurn } from "../local-turn.js";
import {
  branchBoundCallerTurnId,
  type InboxWorkSelection,
  isAskResolved,
  next,
  prefixRows,
  type WriteModeSwitchMessage,
} from "../next-inbox-work.js";
import { persistAndAppendEvents, persistAndAppendTurnStartEvents } from "../persistence.js";
import type { InboxMessage, Lease, MessageDraft, RunClaim, RunStarter } from "../ports.js";
import { preparationFailureError } from "../preparation-failure.js";
import { hasReferenceEvidence } from "../reference-context.js";
import {
  NoPendingWakeError,
  ReplyRetryUnavailableError,
  WakeRefusedError,
} from "../run-turn-port.js";
import { readTurnPayer, withTurnPayer } from "../runner-selection.js";
import { handBackFingerprint } from "../stop-rule.js";
import { createThreadControls } from "../thread-controls.js";
import type { WorkContextReader } from "../work-context.js";
import { workContextRefreshPublisher } from "../work-context-refresh.js";
import { type WriteModeSwitchPort, writeModeSwitchTurn } from "../write-mode-switch.js";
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
  LostRunError,
  type ReservationWrite,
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
      "release" | "abandon" | "withExclusiveThread" | "cancelExecution" | "holder" | "wakeRefusal"
    >;
    workContext: WorkContextReader;
    notices: NoticePort;
    runStarter: RunStarter;
    scheduleWake(task: () => Promise<void>): void;
    onExecutionCancelled?(threadId: ThreadId, executionId: string): void;
    writeModeSwitch: WriteModeSwitchPort;
    resolveTurnRunner: (input: {
      thread: Pick<Thread, "kind">;
      turnRole: Turn["role"];
      route?: import("../runner-selection.js").TurnRouteDecision;
    }) => RunnerKind;
  },
) {
  const { inbox, leaseStore, threadLock } = deps;
  const schedulePostCommit = (task: () => Promise<void>) =>
    deps.schedulePostCommit(() =>
      deps.backgroundTasks.track(Promise.resolve().then(task), "runtime delivery callback"),
    );
  const settlement = createExecutionSettlement({ ...deps, schedulePostCommit });
  const { ack, deliveredBy, endExecution, settleStaleExecution } = settlement;
  type SelectedDelivery<TSelection> = {
    selection: TSelection;
    pendingBatch: InboxMessage[];
    offPathIds: string[];
    work: Awaited<ReturnType<typeof workBatch>>;
    requiresLock?: boolean;
    eligibilityKey: string;
  };
  async function selectForPreparation(
    threadId: ThreadId,
    at: "run_start",
    retry?: boolean,
  ): Promise<SelectedDelivery<DeliverySelection>>;
  async function selectForPreparation(
    threadId: ThreadId,
    at: "boundary" | "prefix",
    retry?: boolean,
    workMode?: "render" | "defer",
  ): Promise<SelectedDelivery<DeliveryBoundarySelection>>;
  async function selectForPreparation(
    threadId: ThreadId,
    at: "run_start" | "boundary" | "prefix",
    retry = false,
    workMode: "render" | "defer" = "render",
  ): Promise<SelectedDelivery<DeliverySelection | DeliveryBoundarySelection>> {
    const { pendingBatch, boundIds, eligible, offPathIds, eligibilityKey } =
      await eligiblePending(threadId);
    const nextWork: InboxWorkSelection =
      at === "prefix" ? prefixRows(eligible) : next(eligible, at, retry);
    const control = at === "run_start" && nextWork.kind === "control" ? nextWork.control : null;
    const rows = nextWork.kind === "batch" || nextWork.kind === "control" ? nextWork.rows : [];
    const selectedIds = new Set([...rows.map((row) => row.id), ...(control ? [control.id] : [])]);
    const [work, notices, thread] = await Promise.all([
      workBatch(threadId, rows, at === "run_start" ? "ack_only" : workMode),
      deps.notices.peek(threadId),
      deps.repos.threads.findById(threadId),
    ]);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    const selectionFields = {
      batch: work.batch,
      deferred: pendingBatch.filter(
        (row) => row.intent === "message" && !boundIds.has(row.id) && !selectedIds.has(row.id),
      ),
      outstanding: pendingBatch.filter(
        (row) => row.intent === "message" && (boundIds.has(row.id) || selectedIds.has(row.id)),
      ),
      notices,
      activeLeafTurnId: thread.activeLeafTurnId,
    };
    const selection: DeliverySelection | DeliveryBoundarySelection =
      at === "run_start"
        ? { ...selectionFields, next: nextWork }
        : {
            ...selectionFields,
            workContext: work.workContext,
            yieldReply: nextWork.kind === "yield",
          };
    return { selection, pendingBatch, offPathIds, work, eligibilityKey };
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
    const [pendingBatch, projection] = await Promise.all([
      inbox.selectPending(threadId),
      inbox.readPendingProjection(threadId),
    ]);
    const { onPath, offPathIds } = await partitionBranchBoundNotifications(threadId, pendingBatch);
    const boundIds = new Set(projection.run?.messageIds ?? []);
    const continuation = onPath.find(isAskResolved);
    const openAsk = continuation ? null : await deps.repos.asks.findOpenByThread(threadId);
    return {
      pendingBatch,
      boundIds,
      offPathIds,
      eligibilityKey: continuation ? `continuation:${continuation.id}` : openAsk ? "open" : "free",
      eligible: openAsk
        ? []
        : continuation
          ? onPath.filter((row) => row.id === continuation.id || !boundIds.has(row.id))
          : onPath.filter((row) => !boundIds.has(row.id)),
    };
  }
  async function selectionStillCurrent(
    threadId: ThreadId,
    selected: SelectedDelivery<DeliverySelectionFields>,
  ) {
    const [eligibility, thread] = await Promise.all([
      eligiblePending(threadId),
      deps.repos.threads.findById(threadId),
    ]);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    return (
      thread.activeLeafTurnId === selected.selection.activeLeafTurnId &&
      sameInboxBatch(eligibility.pendingBatch, selected.pendingBatch) &&
      eligibility.eligibilityKey === selected.eligibilityKey
    );
  }

  async function prepareAndCommit<
    TSelection extends DeliverySelection | DeliveryBoundarySelection,
    TPrepared,
    TResult,
  >(input: {
    lease: Lease;
    select: (lockHeld: boolean) => Promise<SelectedDelivery<TSelection>>;
    signal?: AbortSignal;
    prepare: (
      selection: TSelection,
      work: Awaited<ReturnType<typeof workBatch>>,
    ) => Promise<TPrepared>;
    hasPreparationFailure: (prepared: TPrepared) => boolean;
    preparedStillCurrent?: (prepared: TPrepared) => Promise<boolean>;
    commit: (
      selection: TSelection,
      work: Awaited<ReturnType<typeof workBatch>>,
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
        const prepared = await input.prepare(selected.selection, selected.work);
        input.signal?.throwIfAborted();
        const result = await threadLock.withThreadLock(threadId, async () => {
          input.signal?.throwIfAborted();
          if (
            !(await selectionStillCurrent(threadId, selected)) ||
            (input.preparedStillCurrent && !(await input.preparedStillCurrent(prepared)))
          )
            return { retry: true as const };
          return { retry: false as const, value: await commitSelected(selected, prepared) };
        });
        if (!result.retry) return result.value;
      }
      return threadLock.withThreadLock(threadId, async () => {
        const selected = await input.select(true);
        input.signal?.throwIfAborted();
        const prepared = await input.prepare(selected.selection, selected.work);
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
      const result = await input.commit(selected.selection, selected.work, prepared, receipt.ids);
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
      deps.scheduleWake(() => deps.runStarter.start(draft.threadId));
    return message;
  };
  let workCursor: ThreadId | undefined;
  async function workBatch(
    threadId: ThreadId,
    batch: InboxMessage[],
    mode: "render" | "ack_only" | "defer",
  ) {
    const ids = batch
      .filter((message) => message.body.kind === "work_context_refresh")
      .map(({ id }) => id);
    if (mode !== "render") {
      return {
        ids: mode === "ack_only" ? ids : [],
        workContext: undefined,
        batch: batch.filter((message) => message.body.kind !== "work_context_refresh"),
      };
    }
    const visible = ids.length > 0 && (await inbox.canMaterializeWork(threadId));
    let first = true;
    return {
      ids: visible ? ids : [],
      workContext: visible ? await deps.workContext.renderForThread(threadId) : undefined,
      batch: batch.filter((message) => {
        if (message.body.kind !== "work_context_refresh") return true;
        if (!visible || !first) return false;
        first = false;
        return true;
      }),
    };
  }
  async function materializePrefix(threadId: ThreadId, workMode: "render" | "defer" = "render") {
    const selected = await selectForPreparation(threadId, "prefix", false, workMode);
    if (selected.offPathIds.length > 0) {
      await ack(threadId, selected.offPathIds, null);
    }
    const { selection, work } = selected;
    const leaf = selection.activeLeafTurnId;
    const [turns, leafTurn] = await Promise.all([
      Promise.all(work.batch.map((message) => turnGraph(deps.repos.turns).findById(message.id))),
      leaf ? turnGraph(deps.repos.turns).findById(leaf) : null,
    ]);
    if (leaf && !leafTurn) throw new Error(`Missing causal turn: ${leaf}`);
    const plan = planMessageTurns({
      threadId,
      batch: work.batch,
      workContext: work.workContext,
      prevTurnId: leaf,
      prevTurnPosition: leafTurn?.position ?? null,
      knownTurnIds: new Set(turns.flatMap((turn) => (turn ? [turn.id] : []))),
    });
    if (plan.events.length > 0) {
      await persistAndAppendTurnStartEvents(deps, threadId, leaf, leaf, async () => ({
        result: undefined,
        events: plan.events,
      }));
      await ack(threadId, work.ids);
    }
  }
  async function materializeIdle(threadId: ThreadId) {
    await deps.runClaim.withExclusiveThread(threadId, async () => {
      await settleStaleExecution(threadId);
      await threadLock.withThreadLock(threadId, async () => {
        if (await inbox.canMaterializeWork(threadId)) await materializePrefix(threadId);
      });
    });
    return (await inbox.selectPending(threadId)).some(
      (message) => message.body.kind === "work_context_refresh",
    )
      ? ("pending" as const)
      : ("delivered" as const);
  }
  async function selectRunStart(
    threadId: ThreadId,
    retryOf: TurnId | undefined,
    lockHeld: boolean,
  ) {
    for (;;) {
      const selected = await selectForPreparation(threadId, "run_start", !!retryOf);
      const due = selected.selection.next;
      if (due.kind !== "switch") {
        await assertRetryLeaf(threadId, selected.selection.activeLeafTurnId, retryOf);
        return selected;
      }
      if (!lockHeld) return { ...selected, requiresLock: true };
      await applyDueSwitch(threadId, due.control, retryOf);
    }
  }
  async function assertRetryLeaf(threadId: ThreadId, leaf: TurnId | null, retryOf?: TurnId) {
    if (!retryOf) return;
    const { latest } = await latestRowAt(deps.repos.turns, leaf);
    if (latest?.id !== retryOf) throw new ReplyRetryUnavailableError(threadId);
  }
  async function applyDueSwitch(
    threadId: ThreadId,
    control: WriteModeSwitchMessage,
    retryOf?: TurnId,
  ) {
    const thread = await deps.repos.threads.findById(threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    const mode = control.body.mode;
    const leaf = thread.activeLeafTurnId as TurnId | null;
    await assertRetryLeaf(threadId, leaf, retryOf);
    const leafTurn = leaf ? await turnGraph(deps.repos.turns).findById(leaf) : null;
    if (leaf && !leafTurn) throw new Error(`Missing causal turn: ${leaf}`);
    const { turn, block } = writeModeSwitchTurn({
      threadId,
      prevTurnId: leaf,
      position: nextTurnPosition(leafTurn),
      mode,
      controlMessageId: control.id,
      notice: await deps.writeModeSwitch.renderNotice(threadId, mode),
    });
    await persistAndAppendTurnStartEvents(deps, threadId, leaf, leaf, async () => {
      await deps.repos.threads.setAiWriteMode(threadId, mode);
      inbox.markRunStateChanged(threadId);
      return {
        result: undefined,
        events: [
          { type: "turn.created" as const, turn },
          { type: "block.upserted" as const, block },
        ],
      };
    });
    await ack(threadId, [control.id]);
  }
  const threadChanged = workContextRefreshPublisher(inbox);
  type PreparedAdoption<TCurrent> = {
    kind: "adopt";
    batch: InboxMessage[];
    work: Awaited<ReturnType<typeof workBatch>>;
    committedWorkIds: string[];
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
    work: Awaited<ReturnType<typeof workBatch>>,
  ): Promise<PreparedAdoption<TCurrent>> {
    const { lease } = input;
    const batch = selection.batch;
    const threadId = lease.threadId;
    const committed: InboxMessage[] = [];
    const committedWorkIds: string[] = [];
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
      const systemUpdate = SystemUpdateMetadataCodec.safeParse(turn.metadata);
      if (message) committed.unshift(message);
      else if (systemUpdate.success && systemUpdate.data.section === "work_context") {
        committedWorkIds.push(turn.id);
        committed.unshift({
          id: turn.id,
          threadId,
          seq: 0,
          intent: "notice",
          provenance: { kind: "system", source: "work_context" },
          body: { kind: "work_context_refresh" },
          idempotencyKey: turn.id,
          enqueuedAt: turn.createdAt,
          deliveredAt: turn.createdAt,
        });
      }
      leaf = (turn.prevTurnId as TurnId | null | undefined) ?? null;
    }
    const committedIds = new Set(committed.map((message) => message.id));
    const orderedBatch = [
      ...committed,
      ...batch.filter((message) => !committedIds.has(message.id)),
    ];
    const split =
      !!work.workContext ||
      committedWorkIds.length > 0 ||
      orderedBatch.some(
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
        workContext: work.workContext,
      });
      prepared = await input.prepareNextContext(drain, preparedCurrent, {
        ...selection,
        continueTask: input.continueTask,
      });
      if (prepared.context) {
        runnerKind = deps.resolveTurnRunner({
          thread: prepared.context.thread,
          turnRole: prepared.compaction?.kind === "compact" ? "compaction" : "assistant",
          route: prepared.payer?.route,
        });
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
        workContext: work.workContext,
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
      work,
      committedWorkIds,
      expectedLeaf,
      expectedLeafPosition: expectedLeafTurn?.position ?? null,
      drain,
      prepared,
      runnerKind,
      split:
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
            expectedForgetting?: import("../forget-failed-attempt.js").ForgettingDecision;
            persistPromptBake?: () => Promise<void>;
            claimExistingTurn?: () => Promise<void>;
            admit?: () => Promise<void>;
            workIds: string[];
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
      await ack(lease.threadId, reservation.workIds);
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
      work,
      committedWorkIds,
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

    drain.ackIds = [...new Set([...receiptIds, ...drain.ackIds])].filter(
      (id) => !work.ids.includes(id) && !committedWorkIds.includes(id),
    );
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
            writeMode: currentTurn.writeMode,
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

    await ack(threadId, work.ids);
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
      select: () => selectForPreparation(input.lease.threadId, "boundary"),
      signal: input.signal,
      prepare: (selection, work): Promise<PreparedAdoption<TCurrent> | PreparedYield<TCurrent>> =>
        selection.yieldReply ? prepareYield(input) : prepareAdoption(input, selection, work),
      hasPreparationFailure: (prepared) =>
        prepared.kind === "yield" || prepared.preparationFailure !== undefined,
      commit: async (_selection, _work, prepared, receiptIds) =>
        prepared.kind === "yield"
          ? commitYield(input, prepared)
          : commitAdoption(input, prepared, receiptIds),
    });
  }

  async function startBoundary<T>(input: RunStartBoundary<T>): Promise<T> {
    const { lease } = input;
    const result = await prepareAndCommit({
      lease,
      select: (lockHeld) => selectRunStart(lease.threadId, input.retryOf, lockHeld),
      signal: input.signal,
      prepare: input.prepare,
      preparedStillCurrent: async (prepared) =>
        !prepared || "retire" in prepared || ((await prepared.setupStillCurrent?.()) ?? true),
      hasPreparationFailure: (prepared) =>
        !prepared || "retire" in prepared || prepared.preparationFailure !== undefined,
      commit: async (selection, work, prepared) => {
        if (!prepared) return null;
        if ("retire" in prepared) {
          await ack(lease.threadId, [...prepared.retire]);
          return null;
        }
        const controlIds = prepared.completedControlIds ?? [];
        await commitReservation(lease, selection.activeLeafTurnId, {
          ...prepared,
          kind: "start",
          workIds: work.ids,
          controlIds,
          messageIds: prepared.messageIds.filter(
            (id) => !work.ids.includes(id) && !controlIds.includes(id),
          ),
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

  return {
    ...createThreadControls({
      withThreadLock: threadLock.withThreadLock,
      findMessage: inbox.findMessage,
      enqueue,
      enqueueWithoutWake: inbox.enqueue,
      async enqueueSettled(draft, cancelledIds) {
        const message = await inbox.enqueue(draft);
        await ack(draft.threadId, [...cancelledIds, message.id]);
      },
      selectPending: inbox.selectPending,
      async threadWriteMode(threadId) {
        const thread = await deps.repos.threads.findById(threadId);
        if (!thread) throw new Error(`Thread not found: ${threadId}`);
        return thread.aiWriteMode;
      },
      async setWorkDefault(threadId, mode) {
        const thread = await deps.repos.threads.findById(threadId);
        if (thread?.workId)
          await deps.writeModeSwitch.setWorkDefault(
            thread.workId as WorkId,
            mode,
            thread.projectId,
          );
      },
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
    threadChanged,
    async workChanged(workId: WorkId, origin?: { originThreadId?: ThreadId }) {
      const mutationId = crypto.randomUUID();
      for (const threadId of await inbox.workNoticeTargets(workId)) {
        if (threadId === origin?.originThreadId) continue;
        await threadChanged(threadId, mutationId);
      }
    },
    materializeIdle,
    async yieldsAtBoundary(threadId: ThreadId) {
      return next((await eligiblePending(threadId)).eligible, "boundary").kind === "yield";
    },
    async sweepWorkNotices() {
      let threads = await inbox.pendingWorkThreads(100, workCursor);
      if (threads.length === 0 && workCursor) threads = await inbox.pendingWorkThreads(100);
      workCursor = threads.at(-1);
      const results = await Promise.allSettled(threads.map(materializeIdle));
      const failed = results.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
      return threads.length;
    },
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
          materializePrefix: () => materializePrefix(threadId, "defer"),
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
    ackWithResponse: settlement.ackWithResponse,
    storeUnderLease: settlement.storeUnderLease,
    close: async (input: CloseBoundaryInput) => {
      const threadId = input.lease.threadId;
      return threadLock.withThreadLock(threadId, async () => {
        const receipt = await leaseStore.lockReceipt(input.lease);
        const cause = settlement.closeCause(input, receipt);
        if (input.continueOnPending && cause.kind === "success") {
          const { selection } = await selectForPreparation(threadId, "boundary");
          if (
            selection.batch.some((message) => message.intent === "message") ||
            selection.workContext
          ) {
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
