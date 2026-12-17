import { type MeridianError, meridianErrorFromSystem } from "@meridian/contracts/errors";
import type { ProjectId, ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { Block, Thread, ThreadWorkBinding, Turn } from "@meridian/contracts/threads";
import { emitEvent } from "../../../observability/index.js";
import {
  agentRequestMetadata,
  buildLocalActiveLineage,
  compactionTurnMetadata,
  loadLocalActivePath,
  loadThreadConversationContext,
  nextTurnPosition,
  ThreadConversationContextError,
  TurnStartConflictError,
  writerSendMetadata,
  writeTargetSwitchMetadata,
} from "../../../threads/index.js";
import { admitRun, readContinuation } from "../../spawn/run-admission.js";
import { localBlockFromEvent } from "../block-helpers.js";
import {
  createLocalTurn,
  currentTurnKind,
  reservationTurn,
  withTargetChangeHops,
} from "../controls/local-turn.js";
import { LOOP_RUNNER } from "../controls/thread-setup.js";
import { persistWriterTurn } from "../controls/writer-enqueue.js";
import { executeLoop } from "../execution/execute-loop.js";
import { activatedSkillMetadata, readActivatedSkillSlugs } from "../prompt/activated-skills.js";
import { planMessageTurns } from "../prompt/inbox-context.js";
import { recordReferenceEvidence } from "../prompt/reference-context.js";
import type { PreparedRequest } from "../prompt/request-preparation.js";
import {
  applyPersistedBake,
  persistPreparedPromptBake,
  threadModelId,
} from "../prompt/turn-context-assembly.js";
import {
  type DrainRunLoopInput,
  isDrainRun,
  type PreparedLoop,
  type RunLoopInput,
} from "../run-turn-port.js";
import { rebakeThread } from "./begin-prompt-epoch.js";
import { prepareBoundaryRequest, prepareSkillBodyTurn } from "./boundary-preparation.js";
import { decideForgetting, loadForgettingFacts } from "./forget-failed-attempt.js";
import { isTargetChanged } from "./next-inbox-work.js";
import type { OrchestratorDeps } from "./orchestrator.js";
import { asPreparationFailure, RequestPreparationError } from "./run-failure.js";
import {
  adoptTurnPayer,
  deriveTurnRoute,
  flowCreditsPayer,
  parseTurnPayer,
  readTurnPayer,
  type TurnPayer,
  withTurnPayer,
} from "./runner-selection.js";

async function readParentTurnPayer(
  deps: Pick<OrchestratorDeps, "repos">,
  input: {
    parentTurnId?: TurnId | null;
    parentThreadId?: ThreadId | null;
    parentExecutionId?: string | null;
  },
): Promise<TurnPayer | null> {
  if (input.parentTurnId) {
    const parentTurn = await deps.repos.turns.findById(input.parentTurnId);
    const payer = readTurnPayer(parentTurn);
    if (payer) return payer;
  }
  if (input.parentThreadId && input.parentExecutionId) {
    const executionTurns = await deps.repos.turns.listByExecution(
      input.parentThreadId,
      input.parentExecutionId,
    );
    for (let index = executionTurns.length - 1; index >= 0; index -= 1) {
      const payer = readTurnPayer(executionTurns[index]);
      if (payer) return payer;
    }
  }
  return null;
}

async function resolveAdoptedPayer(
  deps: OrchestratorDeps,
  thread: Thread,
  input: RunLoopInput,
): Promise<TurnPayer> {
  if (!isDrainRun(input) && input.child) {
    if (input.child.payer) return input.child.payer;
    const inherited = await readParentTurnPayer(deps, {
      parentTurnId:
        input.executionReport?.correlation.callerTurnId ?? (thread.originTurnId as TurnId | null),
      parentThreadId: input.child.parentThreadId,
      parentExecutionId: input.child.parentExecutionId,
    });
    return inherited ?? flowCreditsPayer();
  }
  if (isDrainRun(input) && !input.retryOf) {
    const pending = await deps.delivery.readPendingProjection(input.threadId);
    const askControl = pending.messages.find(
      (message) => message.intent === "control" && message.body.kind === "ask_resolved",
    );
    if (askControl?.body.kind === "ask_resolved") {
      const queuedPayer = parseTurnPayer(askControl.body.payer);
      if (queuedPayer) return queuedPayer;
      // Backward-compatible read for pre-cleanup in-flight ask_resolved messages.
      const ask = await deps.repos.asks.findById(askControl.body.askId);
      const askTurn = ask ? await deps.repos.turns.findById(ask.askingTurnId) : null;
      const askPayer = readTurnPayer(askTurn);
      if (askPayer) return askPayer;
    } else if (pending.messages.some(isTargetChanged)) {
      const targetChanged = pending.messages.find(isTargetChanged);
      const queuedPayer = parseTurnPayer(targetChanged?.body.payer);
      if (queuedPayer) return queuedPayer;
    } else if (thread.kind === "subagent") {
      const latestMessage = [...pending.messages]
        .reverse()
        .find((message) => message.intent === "message");
      if (latestMessage?.body.kind === "text") {
        const queuedPayer = parseTurnPayer(latestMessage.body.payer);
        if (queuedPayer) return queuedPayer;
      }
      // Backward-compatible read for pre-cleanup in-flight subagent messages.
      if (latestMessage?.provenance.kind === "agent") {
        const parentTurnId = (latestMessage.provenance.notify?.turnId ??
          thread.originTurnId) as TurnId | null;
        const parentPayer = await readParentTurnPayer(deps, { parentTurnId });
        if (parentPayer) return parentPayer;
      }
    }
  }
  return adoptTurnPayer(deps, thread.userId);
}

export async function prepareLoop(
  deps: OrchestratorDeps,
  input: RunLoopInput,
): Promise<PreparedLoop> {
  const { repos } = deps;
  const thread = await repos.threads.findById(input.threadId);
  if (!thread) {
    throw new Error(`Thread not found: ${input.threadId}`);
  }

  const [admissionModelId, adoptedPayer] = await Promise.all([
    threadModelId({
      thread,
      agentRevisions: deps.agentRevisions,
      agentCatalog: deps.agentCatalog,
      gateway: deps.gateway,
    }),
    resolveAdoptedPayer(deps, thread, input),
  ]);
  const admissionRoute = deriveTurnRoute(adoptedPayer, admissionModelId, deps.modelMaker);
  if (
    admissionRoute.kind === "flow_credits" &&
    !(await deps.billingUsage.canStartTurn(thread.userId))
  ) {
    if (isDrainRun(input)) await deps.delivery.blockForUsage(input.lease);
    throw meridianErrorFromSystem(
      "credits_exhausted",
      "Your credits are used up; add credits before starting a new turn",
    );
  }

  if (isDrainRun(input)) {
    return runDrainTurn(deps, input, crypto.randomUUID(), adoptedPayer);
  }
  const userTurnId = crypto.randomUUID() as TurnId;
  const userMetadata = input.userTurnMetadata;
  const skillMetadata = activatedSkillMetadata(input.activatedSkillSlugs ?? []);
  const metadata = writerSendMetadata({
    ...(userMetadata && typeof userMetadata === "object" && !Array.isArray(userMetadata)
      ? userMetadata
      : {}),
    ...(skillMetadata && typeof skillMetadata === "object" && !Array.isArray(skillMetadata)
      ? skillMetadata
      : {}),
    ...(input.child
      ? agentRequestMetadata(input.child.origin, {
          threadId: input.child.parentThreadId,
          ...input.child.sender,
        })
      : {}),
  });
  let reservedTurnId: TurnId | undefined;
  const userTurn = await deps.delivery.withThreadLock(input.threadId, async (producer) => {
    return persistWriterTurn({
      persistence: deps,
      threadId: input.threadId,
      userTurnId,
      userBlocks: input.userBlocks ?? [{ type: "text", text: input.userText }],
      userTurnMetadata: metadata,
      seedBlocks: input.seedBlocks,
      origin: input.child ? "system" : "writer",
      producer,
      afterTurnCreated: () => {
        reservedTurnId = crypto.randomUUID() as TurnId;
      },
      draft: {
        id: userTurnId,
        threadId: input.threadId,
        intent: "message",
        provenance: input.child
          ? { kind: "agent", threadId: input.threadId }
          : { kind: "writer", actorId: thread.userId },
        body: { kind: "text", text: input.userText },
        idempotencyKey: userTurnId,
        ...(input.child
          ? {
              sender: {
                threadId: input.child.parentThreadId,
                executionId: input.child.parentExecutionId,
              },
            }
          : {}),
      },
    });
  });
  try {
    if (!reservedTurnId) throw new Error("Direct writer turn did not allocate its reservation ID");
    return await runDrainTurn(deps, { ...input, drain: true }, reservedTurnId, adoptedPayer);
  } catch (error) {
    if (input.signal?.aborted) {
      await deps.delivery.withThreadLock(input.threadId, (producer) =>
        producer.acknowledge([userTurn.id]),
      );
    }
    throw error;
  }
}

async function runDrainTurn(
  deps: OrchestratorDeps,
  input: DrainRunLoopInput,
  reservedTurnId: TurnId,
  adoptedPayer: TurnPayer,
): Promise<PreparedLoop> {
  const setup = await deps.delivery.advanceBoundary({
    currentTurn: null,
    lease: input.lease,
    signal: input.signal,
    retryOf: input.retryOf,
    async prepare(selection) {
      const setupThread = selection.thread;
      const batch = selection.batch;
      const control = selection.next.kind === "control" ? selection.next.control : null;
      const hint = control?.body.kind === "ask_resolved" ? control.body : null;
      const read = hint ? await readContinuation(deps.repos.asks, input.threadId, hint) : null;
      if (read === "retire" && control) return { retire: [control.id] };
      const continuation = read === "retire" ? null : read;
      const targetChangedControl = control && isTargetChanged(control) ? control : null;
      const requestControl =
        control?.body.kind === "compact"
          ? (control as import("./next-inbox-work.js").ControlMessage)
          : null;
      if (selection.next.kind === "none" && !input.replyTurnId) return null;
      const [ctx, selectedBinding] = await Promise.all([
        loadRunStartContext(deps, setupThread),
        deps.agentRevisions.readThreadBinding(setupThread.id),
      ]);
      const isAnchoredCompactControl =
        requestControl?.body.kind === "compact" && Boolean(requestControl.body.editOfTurnId);
      const anchoredCompact = isAnchoredCompactControl
        ? await deps.repos.turns.findByControlId(input.threadId, requestControl.id)
        : null;
      if (isAnchoredCompactControl) {
        if (
          !anchoredCompact ||
          anchoredCompact.status !== "pending" ||
          anchoredCompact.executionId !== null ||
          !ctx.priorTurns.some((turn) => turn.id === anchoredCompact.id)
        ) {
          return { retire: [requestControl.id] };
        }
      }
      let preparationError: Error | MeridianError | null = ctx.contextError;
      const forgetting = anchoredCompact
        ? { forget: [], reason: null, ends: [] }
        : decideForgetting(
            await loadForgettingFacts(deps.repos, input.threadId, selection.activeLeafTurnId),
            {
              closes: true,
              reservationExecutionId: input.lease.executionId,
              retries: input.retryOf ?? null,
            },
          );
      const forgotten = new Set(forgetting.forget);
      const deferred = new Set(selection.deferred.map((message) => message.id));
      const stays = <T extends { id: string }>(turns: readonly T[]) =>
        turns.filter((turn) => !forgotten.has(turn.id) && !deferred.has(turn.id));
      const staysBlocks = (blocks: readonly Block[]) =>
        blocks.filter((block) => !forgotten.has(block.turnId) && !deferred.has(block.turnId));
      const anchorLocalIdx = anchoredCompact
        ? ctx.localTurns.findIndex((turn) => turn.id === anchoredCompact.id)
        : -1;
      const anchorPriorIdx = anchoredCompact
        ? ctx.priorTurns.findIndex((turn) => turn.id === anchoredCompact.id)
        : -1;
      const effectivePriorTurns =
        anchoredCompact && anchorPriorIdx >= 0
          ? ctx.priorTurns.slice(0, anchorPriorIdx)
          : ctx.priorTurns;
      const effectiveLocalTurnsRaw =
        anchoredCompact && anchorLocalIdx >= 0
          ? ctx.localTurns.slice(0, anchorLocalIdx)
          : ctx.localTurns;
      const effectiveLocalTurnIds = new Set(effectiveLocalTurnsRaw.map((turn) => turn.id));
      const effectiveLocalBlocks = anchoredCompact
        ? ctx.localBlocks.filter((block) => effectiveLocalTurnIds.has(block.turnId))
        : ctx.localBlocks;
      const prevTurnId = anchoredCompact
        ? ((anchoredCompact.prevTurnId ?? null) as TurnId | null)
        : ctx.prevTurnId;
      const priorTurns = effectivePriorTurns;
      const localTurns = stays(effectiveLocalTurnsRaw);
      const inheritedTurns = stays(ctx.inheritedTurns);
      const inheritedBlocks = staysBlocks(ctx.inheritedBlocks);
      const existingTurns = [...inheritedTurns, ...priorTurns];
      const previousTurn = prevTurnId
        ? (existingTurns.find((turn) => turn.id === prevTurnId) ?? null)
        : null;
      if (prevTurnId && !previousTurn) throw new Error(`Missing causal turn: ${prevTurnId}`);
      const turnById = new Map(
        [...inheritedTurns, ...priorTurns].map((turn) => [turn.id as string, turn]),
      );
      const retryReservedFor = input.retryOf
        ? (turnById.get(input.retryOf)?.reservedForUserTurnIds ?? [])
        : [];
      const knownTurnIds = new Set([
        ...inheritedTurns.map((turn) => turn.id as TurnId),
        ...priorTurns.map((turn) => turn.id as TurnId),
      ]);
      let skillBody: Awaited<ReturnType<typeof prepareSkillBodyTurn>> | null = null;
      const makePlan = (notices: typeof selection.notices) =>
        planMessageTurns({
          threadId: input.threadId,
          batch: anchoredCompact ? [] : batch,
          prevTurnId: skillBody?.turn.id ?? prevTurnId,
          prevTurnPosition: skillBody?.turn.position ?? previousTurn?.position ?? null,
          knownTurnIds,
          notices: anchoredCompact ? [] : notices,
        });
      const activatedSkillSlugs = anchoredCompact
        ? []
        : [
            ...new Set(
              batch.flatMap((message) => {
                const turn = turnById.get(message.id);
                return turn ? readActivatedSkillSlugs(turn) : [];
              }),
            ),
          ];
      if (!preparationError && activatedSkillSlugs.length) {
        try {
          if (!prevTurnId || !previousTurn)
            throw new Error("Activated skill body has no invoking turn");
          skillBody = await prepareSkillBodyTurn({
            slugs: activatedSkillSlugs,
            deps,
            thread: setupThread,
            threadId: input.threadId,
            invokingTurnId: prevTurnId,
            invokingTurnPosition: previousTurn.position,
          });
        } catch (error) {
          if (input.signal?.aborted) throw error;
          preparationError = asPreparationFailure(error);
        }
      }
      let plan = makePlan(preparationError ? [] : selection.notices);
      const referenceUserTurnId =
        [...plan.turns].reverse().find((turn) => turn.role === "user")?.id ??
        [...localTurns, ...inheritedTurns].reverse().find((turn) => turn.role === "user")?.id ??
        prevTurnId ??
        reservedTurnId;
      const replyBinding: ThreadWorkBinding | undefined = setupThread.workId
        ? { workId: setupThread.workId, draftId: setupThread.draftId }
        : undefined;
      let preflight: PreparedRequest | null = null;
      if (!preparationError) {
        try {
          const previousBlocks = staysBlocks(effectiveLocalBlocks);
          const prepareInput = {
            deps: {
              ...deps,
              agentRevisions: {
                ...deps.agentRevisions,
                readThreadBinding: (id: string) =>
                  id === setupThread.id
                    ? Promise.resolve(selectedBinding)
                    : deps.agentRevisions.readThreadBinding(id),
              },
            },
            allowPromptRebake: true,
            thread: setupThread,
            threadId: input.threadId,
            referenceTurnId: referenceUserTurnId,
            currentTurnId: anchoredCompact?.id ?? input.replyTurnId ?? reservedTurnId,
            control: requestControl,
            ...(replyBinding ? { workBinding: replyBinding } : {}),
            outstanding: anchoredCompact ? [] : selection.outstanding,
            retryReservedFor,
            turns: [...inheritedTurns, ...localTurns],
            blocks: [...inheritedBlocks, ...previousBlocks],
            payer: adoptedPayer,
            drain: {
              turns: [...(skillBody ? [skillBody.turn] : []), ...plan.turns],
              blocks: [
                ...plan.blocks.map(localBlockFromEvent),
                ...(skillBody ? [localBlockFromEvent(skillBody.block)] : []),
              ],
            },
            baseTools: input.tools ?? deps.toolExecutor.getDefinitions?.(),
            signal: input.signal,
          };
          preflight = await prepareBoundaryRequest(prepareInput);
        } catch (error) {
          if (input.signal?.aborted) throw error;
          preparationError = asPreparationFailure(error);
        }
      }
      if (preparationError) {
        preflight = null;
        skillBody = null;
        plan = makePlan([]);
      }
      const preparedUpdateTurn = preflight?.turns.at(-1);
      const isCompactionTurn =
        Boolean(anchoredCompact) ||
        preflight?.compaction.kind === "compact" ||
        (preparationError !== null && control?.body.kind === "compact");
      const turnRole = isCompactionTurn ? "compaction" : "assistant";
      const preparedModelId =
        preflight?.assembled.resolvedModel?.id ??
        preflight?.assembled.generateRequest.model ??
        (await threadModelId({
          thread: setupThread,
          agentRevisions: deps.agentRevisions,
          agentCatalog: deps.agentCatalog,
          gateway: deps.gateway,
        }));
      const preparedRoute = deriveTurnRoute(adoptedPayer, preparedModelId, deps.modelMaker);
      const runnerKind =
        deps.hostedHarness?.resolveRunner({
          threadKind: setupThread.kind,
          turnRole,
          route: preparedRoute,
        }) ?? LOOP_RUNNER;
      const anchoredMetadata: Turn["metadata"] =
        anchoredCompact && preflight?.compaction.kind === "compact"
          ? {
              trigger: preflight.compaction.trigger,
              ...(preflight.compaction.plan.outcome === "planned"
                ? compactionTurnMetadata({
                    compactedThrough: preflight.compaction.plan.compactedThrough,
                    pinnedRequestTurnIds: preflight.compaction.plan.pinnedRequests.map(
                      (turn) => turn.id,
                    ),
                  })
                : {}),
              ...(preflight.compaction.controlMessageId
                ? { controlMessageId: preflight.compaction.controlMessageId }
                : {}),
              ...(preflight.compaction.instructions
                ? { instructions: preflight.compaction.instructions }
                : {}),
            }
          : (anchoredCompact?.metadata ?? null);
      const lastAssistantTurn = [...inheritedTurns, ...localTurns]
        .reverse()
        .find((turn) => turn.role === "assistant" && turn.forgottenBy == null);
      const beforeReservedTurn =
        preparedUpdateTurn ?? plan.turns.at(-1) ?? skillBody?.turn ?? previousTurn;
      let writeTargetDividerTurn: Turn | null = null;
      if (
        !anchoredCompact &&
        turnRole === "assistant" &&
        lastAssistantTurn &&
        lastAssistantTurn.draftId !== setupThread.draftId
      ) {
        const draftLabel = setupThread.draftId
          ? ((await deps.workContext.readBinding(setupThread.id, replyBinding)).draftLabel ?? null)
          : null;
        writeTargetDividerTurn = createLocalTurn({
          threadId: input.threadId,
          prevTurnId: preparedUpdateTurn?.id ?? plan.leafTurnId ?? skillBody?.turn.id ?? prevTurnId,
          position: nextTurnPosition(beforeReservedTurn),
          role: "system",
          origin: "system",
          status: "complete",
          metadata: writeTargetSwitchMetadata({
            draftId: setupThread.draftId,
            draftLabel,
          }),
        });
        writeTargetDividerTurn.completedAt = writeTargetDividerTurn.createdAt;
      }
      const reservedTurn: Turn = anchoredCompact
        ? {
            ...anchoredCompact,
            executionId: input.lease.executionId,
            runnerKind,
            workId: setupThread.workId,
            draftId: setupThread.draftId,
            metadata: anchoredMetadata,
          }
        : reservationTurn(
            {
              id:
                preflight?.compaction.kind === "compact"
                  ? crypto.randomUUID()
                  : (input.replyTurnId ?? reservedTurnId),
              threadId: input.threadId,
              prevTurnId:
                writeTargetDividerTurn?.id ??
                preparedUpdateTurn?.id ??
                plan.leafTurnId ??
                skillBody?.turn.id ??
                prevTurnId,
              position: nextTurnPosition(writeTargetDividerTurn ?? beforeReservedTurn),
              runnerKind,
              workId: setupThread.workId,
              draftId: setupThread.draftId,
              identity: {
                executionId: input.lease.executionId,
                reservedForUserTurnIds: [
                  ...new Set([...retryReservedFor, ...selection.outstanding.map(({ id }) => id)]),
                ],
                ...(input.retryOf && input.replyTurnId
                  ? { retry: { of: input.retryOf, replyTurnId: input.replyTurnId } }
                  : {}),
              },
            },
            preflight?.compaction ?? { kind: "generate" },
          );
      if (!anchoredCompact && preparationError && control?.body.kind === "compact") {
        reservedTurn.role = "compaction";
        reservedTurn.origin = "system";
        reservedTurn.status = "pending";
        reservedTurn.metadata = {
          trigger: "manual",
          controlMessageId: control.id,
          ...(control.body.instructions ? { instructions: control.body.instructions } : {}),
          ...(input.retryOf && input.replyTurnId
            ? { retryOf: input.retryOf, retryReplyId: input.replyTurnId }
            : {}),
        };
      }
      reservedTurn.metadata = withTurnPayer(reservedTurn.metadata, adoptedPayer);
      if (targetChangedControl && !batch.some((message) => message.provenance.kind === "writer")) {
        reservedTurn.metadata = withTargetChangeHops(
          reservedTurn.metadata,
          targetChangedControl.body.hops,
        );
      }
      const pendingBake = preflight?.assembled.pendingBake;
      const rebake = pendingBake?.kind === "swap" ? pendingBake : undefined;
      const epochBoundary =
        !anchoredCompact && rebake
          ? createLocalTurn({
              threadId: input.threadId,
              position: nextTurnPosition(previousTurn),
              prevTurnId,
              role: "system",
              origin: "system",
              status: "pending",
            })
          : null;
      const value = {
        thread: setupThread,
        preparationError,
        controlTurns: [
          ...(preflight?.turns ?? []),
          ...(writeTargetDividerTurn ? [writeTargetDividerTurn] : []),
        ],
        reservedTurn,
        skillBody,
        referenceUserTurnId,
        preflight,
        preparedPayer: adoptedPayer,
        messageTurns: plan.turns,
        localTurns: epochBoundary ? [...localTurns, epochBoundary] : localTurns,
        inheritedTurns,
        inheritedBlocks,
        executionAdmitted:
          (!anchoredCompact && selection.outstanding.length > 0) ||
          !!input.replyTurnId ||
          !!continuation,
        carriedReservedFor: reservedTurn.role === "assistant" ? [] : retryReservedFor,
      };
      const events = [
        ...(skillBody
          ? [
              { type: "turn.created" as const, turn: skillBody.turn },
              { type: "block.upserted" as const, block: skillBody.block },
            ]
          : []),
        ...plan.events,
        ...(preflight?.events ?? []),
        ...(writeTargetDividerTurn
          ? [{ type: "turn.created" as const, turn: writeTargetDividerTurn }]
          : []),
        ...(anchoredCompact ? [] : [{ type: "turn.created" as const, turn: reservedTurn }]),
      ];
      return {
        value,
        turnId: reservedTurn.id,
        completedControlIds:
          control && (control.body.kind === "compact" || continuation || targetChangedControl)
            ? [control.id]
            : [],
        turnKind: currentTurnKind(reservedTurn),
        messageIds: anchoredCompact ? [] : [...batch.map(({ id }) => id)],
        ...(preparationError === null ? {} : { preparationFailure: preparationError }),
        events,
        expectedForgetting: forgetting,
        ...(anchoredCompact
          ? {
              claimExistingTurn: async () => {
                const claimed = await deps.repos.turns.claimQueuedCompaction(anchoredCompact.id, {
                  executionId: input.lease.executionId,
                  runnerKind,
                  workId: setupThread.workId,
                  draftId: setupThread.draftId,
                  metadata: reservedTurn.metadata,
                });
                if (!claimed) {
                  throw new TurnStartConflictError(input.threadId, "already_exists");
                }
              },
            }
          : {}),
        setupStillCurrent: async (currentThread) => {
          const binding = await deps.agentRevisions.readThreadBinding(input.threadId);
          return !(
            currentThread.overrides.model !== setupThread.overrides.model ||
            currentThread.overrides.effort !== setupThread.overrides.effort ||
            currentThread.workId !== setupThread.workId ||
            currentThread.draftId !== setupThread.draftId ||
            binding?.revision?.id !== selectedBinding?.revision?.id ||
            binding?.configuration.catalogSlug !== selectedBinding?.configuration.catalogSlug
          );
        },
        persistPromptBake: preflight
          ? async () => {
              if (epochBoundary && rebake) {
                const bake = await rebakeThread(deps, {
                  threadId: input.threadId,
                  bakeContent: rebake.content,
                  boundaryTurn: epochBoundary,
                });
                const saved = await deps.repos.turns.findById(epochBoundary.id);
                if (!saved) throw new Error("Prompt epoch did not write its boundary turn");
                Object.assign(epochBoundary, saved);
                preflight.assembled.pendingBake = undefined;
                applyPersistedBake(preflight.assembled, bake);
                // The epoch was appended under the same lock, just before these planned turns.
                for (const event of events) {
                  if (event.type === "turn.created" && event.turn.prevTurnId === prevTurnId) {
                    event.turn.prevTurnId = epochBoundary.id;
                  }
                }
                return;
              }
              if (pendingBake?.kind === "initial") {
                await persistPreparedPromptBake(
                  preflight.assembled,
                  deps.repos.threads.bakeInitialPrompt.bind(deps.repos.threads),
                );
                deps.afterCommit(() =>
                  deps.connections?.saved(
                    preflight.assembled.thread,
                    preflight.assembled.held.connections,
                  ),
                );
              } else if (preflight.addedConnections?.length) {
                deps.afterCommit(() =>
                  deps.connections?.saved(
                    preflight.assembled.thread,
                    preflight.addedConnections ?? [],
                  ),
                );
              }
            }
          : undefined,
        admit: async () => {
          if (preflight)
            await recordReferenceEvidence(
              deps,
              {
                projectId: setupThread.projectId as ProjectId,
                threadId: input.threadId,
                turnId: reservedTurn.id,
              },
              preflight.evidence,
            );
          if (value.executionAdmitted)
            await admitRun(deps.repos, {
              thread: setupThread,
              executionTurnId: reservedTurn.id,
              adopted: selection.outstanding,
              continuation,
              executionReport: input.executionReport,
            });
        },
      };
    },
  });

  const {
    reservedTurn,
    skillBody,
    referenceUserTurnId,
    preflight,
    preparedPayer,
    messageTurns,
    localTurns,
    inheritedTurns,
    inheritedBlocks,
  } = setup;
  return {
    userTurnId: referenceUserTurnId,
    currentTurn: {
      id: reservedTurn.id,
      kind: currentTurnKind(reservedTurn),
    },
    execute: async () => {
      if (setup.preparationError) throw new RequestPreparationError(setup.preparationError);
      if (!preflight && reservedTurn.role !== "system")
        throw new Error("Request context is unavailable after preparation failed");
      let nextTurn = reservedTurn;
      let nextThread = preflight?.assembled.thread ?? setup.thread;
      let nextContext = preflight?.assembled;
      let nextPayer = preparedPayer;
      let nextTurns = [
        ...inheritedTurns,
        ...localTurns,
        ...(skillBody ? [skillBody.turn] : []),
        ...messageTurns,
        ...setup.controlTurns,
      ];
      let nextInboxAckIds: string[] | undefined;
      let nextCompaction = preflight?.compaction ?? { kind: "generate" as const };
      let nextExecutionAdmitted = setup.executionAdmitted;
      let nextCarriedReservedFor = setup.carriedReservedFor;

      for (;;) {
        if (nextTurn.role === "assistant" && nextTurn.runnerKind === "claude") {
          if (!deps.hostedHarness) {
            throw new Error("Claude harness runner is not configured");
          }
          if (!nextContext) {
            throw new Error("Request context is unavailable for Claude harness turn");
          }
          return deps.hostedHarness.execute({
            deps,
            input,
            thread: nextThread,
            currentTurn: nextTurn,
            allTurns: nextTurns.some((turn) => turn.id === nextTurn.id)
              ? nextTurns
              : [...nextTurns, nextTurn],
            preparedContext: nextContext,
            inboxAckIds: nextInboxAckIds,
          });
        }
        const result = await executeLoop({
          deps,
          input,
          thread: nextThread,
          reservedTurn: nextTurn,
          initialTurns: nextTurns,
          inheritedBlocks,
          initialContext: nextContext,
          initialPayer: nextPayer,
          initialCompaction: nextCompaction,
          initialExecutionAdmitted: nextExecutionAdmitted,
          carriedReservedFor: nextCarriedReservedFor,
        });
        if (result.kind === "completed") return result.turn;
        nextTurn = result.turn;
        nextThread = result.thread;
        nextContext = result.context;
        nextPayer = result.payer;
        nextTurns = result.turns;
        nextInboxAckIds = result.inboxAckIds;
        nextCompaction = { kind: "generate" };
        nextExecutionAdmitted = true;
        nextCarriedReservedFor = [];
      }
    },
  };
}

async function loadRunStartContext(
  deps: OrchestratorDeps,
  thread: Thread,
): Promise<{
  priorTurns: Turn[];
  localTurns: Turn[];
  localBlocks: Block[];
  inheritedTurns: Turn[];
  inheritedBlocks: Block[];
  prevTurnId: TurnId | null;
  contextError: ThreadConversationContextError | null;
}> {
  const { repos } = deps;
  try {
    const context = await loadThreadConversationContext(
      { threads: repos.threads, turns: repos.turns, blocks: repos.blocks },
      thread,
    );
    const prevTurnId = thread.activeLeafTurnId ?? context.inherited.turns.at(-1)?.id ?? null;
    return {
      priorTurns: context.local.raw,
      localTurns: context.local.turns,
      localBlocks: context.local.blocks,
      inheritedTurns: context.inherited.turns,
      inheritedBlocks: context.inherited.blocks,
      prevTurnId,
      contextError: null,
    };
  } catch (error) {
    if (!(error instanceof ThreadConversationContextError)) throw error;
    emitEvent(deps.eventSink, {
      level: "warn",
      source: "runtime.orchestrator",
      name: "thread.conversation_context.load_failed",
      correlation: { threadId: error.threadId },
      payload: {
        threadId: error.threadId,
        cutoffTurnId: error.originTurnId,
        errorCode: error.code,
      },
    });
    const [priorTurns, handedBack] = await Promise.all([
      loadLocalActivePath(repos.turns, thread.activeLeafTurnId ?? null),
      repos.turns.listHandedBackIds(thread.id),
    ]);
    const local = buildLocalActiveLineage(priorTurns, handedBack);
    const localBlocks =
      local.conversation.length === 0
        ? []
        : await repos.blocks.listByTurnIds(local.conversation.map((turn) => turn.id as TurnId));
    return {
      priorTurns: local.raw,
      localTurns: local.conversation,
      localBlocks,
      inheritedTurns: [],
      inheritedBlocks: [],
      prevTurnId: thread.activeLeafTurnId ?? null,
      contextError: error,
    };
  }
}
