import type { DraftId } from "@meridian/contracts";
import { GENERIC_SUBAGENT_SLUG, type InvocationPatch } from "@meridian/contracts/agents";
import type { InvocationCardProps } from "@meridian/contracts/components";
import {
  ambiguousDraftMessage,
  draftNotFoundMessage,
  noWorkDraftsMessage,
} from "@meridian/contracts/drafts";
import { isMeridianError, meridianErrorFromSystem } from "@meridian/contracts/errors";
import type { AiProviderId } from "@meridian/contracts/providers";
import type { ThreadId, TurnId, WorkId } from "@meridian/contracts/runtime";
import type { ExecutionReportCorrelation, SpawnResult } from "@meridian/contracts/spawn";
import type { Block, Thread, ThreadActivity } from "@meridian/contracts/threads";
import type { ChatDraftIntent, DraftReferenceResolution } from "../../../shared/chat-drafts.js";
import type { EventSink } from "../../observability/index.js";
import type { AgentRevisionStore, BoundAgentCatalog } from "../../packages/index.js";
import type {
  LiveEventWriter,
  SubagentThreadFactory,
  ThreadRepositories,
  ThreadRepository,
  TurnRepository,
} from "../../threads/index.js";
import {
  createBoundConversation,
  inheritedPlacement,
  TurnStartConflictError,
} from "../../threads/index.js";
import type { DeliveryProducer } from "../loop/delivery/runtime-delivery.js";
import { readTurnPayer } from "../loop/lifecycle/runner-selection.js";
import type { RunClaim, WakeRefusal } from "../loop/ports.js";
import { WakeRefusedError } from "../loop/run-turn-port.js";
import { threadReferenceBlock } from "../thread-reference.js";
import { type InvalidArgumentsResult, renderInvalidArguments } from "../tools/invalid-arguments.js";
import { appendSubagentActivity } from "./activity-event.js";
import { authorizeThreadMessage } from "./authorize-thread-message.js";
import type { ChildDriveInput, ChildRunDriver, PreparedChild } from "./child-run-driver.js";
import {
  type ResolveChildInvocationDeps,
  resolveChildInvocation,
} from "./resolve-child-invocation.js";
import { resolveReadableThread } from "./resolve-readable-thread.js";
import {
  invocationAgentName,
  invocationCardProps,
  unadmittedInvocationFailure,
  unadmittedInvocationFailureProps,
} from "./spawn-output.js";
import {
  bindAdmittedInvocationCard,
  persistInvocationCard,
  type SpawnTranscript,
} from "./spawn-transcript.js";

type ChildRunResult = SpawnResult | InvalidArgumentsResult;

export interface SpawnChildInput extends ChildDriveInput {
  parentWorkId?: WorkId;
  workBinding?: import("@meridian/contracts/threads").ThreadWorkBinding;
  agentSlug?: string;
  name?: string;
  draft?: string;
  from?: string;
  appendSystemPrompt?: string;
  overrides?: InvocationPatch;
  signal?: AbortSignal;
}

export interface ThreadMessageChildInput extends ChildDriveInput {
  ref: string;
  toolCallId: string;
  signal?: AbortSignal;
}

export type ChildRunRequest =
  | ({ kind: "spawn" } & SpawnChildInput)
  | ({ kind: "message" } & ThreadMessageChildInput);

export interface ChildRunOptions {
  mode: "foreground" | "background";
  transcript?: SpawnTranscript;
}

export interface ChildRunCoordinatorDeps
  extends Pick<ResolveChildInvocationDeps, "modelFor" | "modelUnavailable"> {
  modelsForByoProviders?: (
    activeByoProviders: ReadonlySet<AiProviderId>,
  ) => Pick<ResolveChildInvocationDeps, "modelFor" | "modelUnavailable">;
  driver: ChildRunDriver;
  readDraftLabel(draftId: DraftId): Promise<string>;
  resolveDraftReference(input: {
    workId: WorkId | null | undefined;
    currentDraftId: DraftId | null;
    reference: string | number;
  }): Promise<DraftReferenceResolution>;
  repos: {
    threads: Pick<
      ThreadRepository,
      "updateSpawnLifecycle" | "findReadableByRef" | "findById" | "lockByIdIncludingDeleted"
    >;
    turns: Pick<TurnRepository, "findById">;
    subagentThreads: SubagentThreadFactory;
    transaction: ThreadRepositories["transaction"];
  };
  resolveWorkMembership(input: {
    threadId: ThreadId;
    projectId: string;
    parentThreadId?: string | null;
    parentWorkId?: WorkId;
  }): Promise<string>;
  eventWriter: LiveEventWriter;
  readActivity: (threadId: ThreadId) => Promise<ThreadActivity>;
  delivery: Pick<DeliveryProducer, "enqueue">;
  wakes: Pick<RunClaim, "wakeRefusal">;
  agentRevisions: Pick<AgentRevisionStore, "readThreadBinding" | "readRevision" | "bindThread">;
  agentCatalog: Pick<BoundAgentCatalog, "resolveAgentSkills" | "resolveSubagent">;
  eventSink: EventSink;
}

export interface ChildRunCoordinator {
  runChild(request: ChildRunRequest, options: ChildRunOptions): Promise<ChildRunResult>;
}

export function createChildRunCoordinator(deps: ChildRunCoordinatorDeps): ChildRunCoordinator {
  const driver = deps.driver;

  async function prepareSpawn(
    input: SpawnChildInput,
    background: boolean,
  ): Promise<PreparedChild | ChildRunResult> {
    let source: Thread | undefined;
    if (input.from !== undefined) {
      const resolved = await resolveReadableThread({
        caller: input.parentThread,
        ref: input.from,
        threads: deps.repos.threads,
      });
      if (!resolved.ok) return { status: "error", error: resolved.error };
      source = resolved.target;
    }
    const seedBlocks = source ? [threadReferenceBlock(source)] : undefined;

    const parentAgent = await deps.agentRevisions.readThreadBinding(input.parentThread.id);
    if (!parentAgent) {
      return {
        status: "error",
        error: meridianErrorFromSystem("spawn_failed", "Caller has no retained Agent binding"),
      };
    }

    const parentTurn = await deps.repos.turns.findById(input.parentTurnId);
    const parentPayer = readTurnPayer(parentTurn);
    const parentByoProviders = new Set<AiProviderId>(
      Object.keys(parentPayer?.byo ?? {}) as AiProviderId[],
    );
    const writerModels = deps.modelsForByoProviders
      ? deps.modelsForByoProviders(parentByoProviders)
      : deps;
    const resolution = await resolveChildInvocation(
      {
        parentAgent,
        resolveSkills: (names) =>
          deps.agentCatalog.resolveAgentSkills(input.parentThread.userId, {
            projectId: input.parentThread.projectId,
            names,
          }),
        resolveSubagent: (slug) =>
          deps.agentCatalog.resolveSubagent(input.parentThread.userId, {
            projectId: input.parentThread.projectId,
            slug,
          }),
        requestedSlug: input.agentSlug?.trim() ?? "",
        ...(input.overrides !== undefined ? { overrides: input.overrides } : {}),
        ...(input.appendSystemPrompt !== undefined
          ? { appendSystemPrompt: input.appendSystemPrompt }
          : {}),
      },
      {
        modelFor: writerModels.modelFor,
        modelUnavailable: writerModels.modelUnavailable,
        agentRevisions: deps.agentRevisions,
      },
    );
    if (!resolution.ok) {
      return "invalidArguments" in resolution
        ? resolution.invalidArguments
        : { status: "error", error: resolution.error };
    }
    const { revision, configuration, resolvedSlug, defaultTitle, invocationOverlay, warnings } =
      resolution;

    let draftWarning: string | null = null;
    const child = await deps.repos.transaction(
      async () => {
        const lockedParent = await deps.repos.threads.lockByIdIncludingDeleted(
          input.parentThread.id as ThreadId,
        );
        const refusal = await deps.wakes.wakeRefusal({
          sender: {
            threadId: input.parentThread.id as ThreadId,
            executionId: input.parentExecutionId,
          },
          receiver: null,
        });
        if (refusal) throw new WakeRefusedError(refusal, null);
        const parent = lockedParent ?? input.parentThread;
        const parentWorkId = (input.workBinding?.workId ??
          parentTurn?.workId ??
          parent.workId ??
          input.parentWorkId) as WorkId | undefined;
        const parentDraftId = (
          input.workBinding !== undefined
            ? input.workBinding.draftId
            : parentTurn !== null && parentTurn !== undefined
              ? parentTurn.draftId
              : parent.draftId
        ) as DraftId | null;
        let explicitDraft: ChatDraftIntent | undefined;
        let parentMayHaveDrafts = parentWorkId !== undefined;
        if (input.draft !== undefined) {
          const resolved = await deps.resolveDraftReference({
            workId: parentWorkId,
            currentDraftId: parentDraftId,
            reference: input.draft,
          });
          if (resolved.kind === "auto") {
            explicitDraft = null;
          } else if (resolved.kind === "no_work") {
            parentMayHaveDrafts = false;
            explicitDraft = null;
            draftWarning = noWorkDraftsMessage(
              "the subagent",
              "To use a draft, switch to a Work with work switch (creating one with work create first if needed).",
            );
          } else if (resolved.kind === "fresh") {
            explicitDraft = resolved.intent;
          } else if (resolved.kind === "matched") {
            explicitDraft = resolved.intent;
          } else if (resolved.kind === "ambiguous") {
            const stay = `the subagent started on ${resolved.currentLabel ?? "Auto-apply"}`;
            draftWarning = ambiguousDraftMessage(resolved.requested, resolved.matches, stay);
          } else {
            const stay = `the subagent started on ${resolved.currentLabel ?? "Auto-apply"}`;
            draftWarning = draftNotFoundMessage(
              resolved.requested,
              stay,
              'Run work drafts to list drafts, or pass "new" to create one.',
            );
          }
        }
        const placement = inheritedPlacement({
          source: {
            workId: parentWorkId ?? null,
            draftId: parentDraftId,
            inNamedWork: parentMayHaveDrafts,
          },
          actor: { isOwner: true, canWriteDraft: true },
          kind: "spawn",
          explicitDraft,
        });
        const created = await createBoundConversation({
          transaction: deps.repos.transaction,
          agentRevisions: deps.agentRevisions,
          revision,
          configuration,
          invocationOverlay,
          createThread: () =>
            deps.repos.subagentThreads.createSubagent({
              id: crypto.randomUUID() as ThreadId,
              userId: input.parentThread.userId,
              projectId: input.parentThread.projectId,
              workId: placement.workId ?? undefined,
              draftIntent: placement.draftId,
              parentThreadId: input.parentThread.id as ThreadId,
              rootThreadId: input.parentThread.rootThreadId as ThreadId,
              originTurnId: input.parentTurnId,
              spawnDepth: input.parentThread.spawnDepth + 1,
              title: input.name ?? defaultTitle,
              spawnStatus: "running",
            }),
          resolveWork: (created) =>
            deps.resolveWorkMembership({
              threadId: created.id as ThreadId,
              projectId: input.parentThread.projectId,
              parentThreadId: input.parentThread.id as ThreadId,
              parentWorkId: placement.workId ?? undefined,
            }),
        });

        await deps.eventWriter.appendEvent(input.parentThread.id as ThreadId, {
          type: "agent.spawn",
          parentThreadId: input.parentThread.id,
          parentTurnId: input.parentTurnId as string,
          childThreadId: created.id,
          agentSlug: resolvedSlug,
          prompt: input.prompt,
          ...(source ? { fromThreadId: source.id } : {}),
        });
        if (background) {
          await deps.eventWriter.appendEvent(input.parentThread.id as ThreadId, {
            type: "background.started",
            parentThreadId: input.parentThread.id,
            parentTurnId: input.parentTurnId as string,
            childThreadId: created.id,
            agentSlug: resolvedSlug,
            name: input.name,
          });
        }
        return created;
      },
      { label: "thread.spawn", projectId: input.parentThread.projectId },
    );

    try {
      const prepared = await driver.register(child, resolvedSlug, {
        background,
        signal: input.signal,
        origin: "spawn",
      });
      await appendSubagentActivity({
        eventWriter: deps.eventWriter,
        readActivity: deps.readActivity,
        parentThreadId: input.parentThread.id as ThreadId,
        childThreadId: child.id,
      });
      const spawnWarnings = draftWarning ? [...warnings, draftWarning] : warnings;
      return {
        ...prepared,
        ...(spawnWarnings.length ? { warnings: spawnWarnings } : {}),
        name: input.name,
        seedBlocks,
        ...(source
          ? {
              from: {
                threadId: source.id as ThreadId,
                ref: source.ref as string,
                title: source.title,
              },
            }
          : {}),
      };
    } catch (error) {
      await deps.repos.threads.updateSpawnLifecycle(child.id as ThreadId, {
        spawnStatus: "failed",
      });
      throw error;
    }
  }

  async function prepareForegroundMessage(
    input: ThreadMessageChildInput,
    target: Thread,
  ): Promise<PreparedChild | SpawnResult> {
    const binding = await deps.agentRevisions.readThreadBinding(target.id);
    if (!binding) {
      return {
        status: "error",
        error: meridianErrorFromSystem(
          "thread_message_target_unavailable",
          "Thread has no retained Agent binding",
        ),
      };
    }
    return driver.register(target, binding.revision?.slug ?? GENERIC_SUBAGENT_SLUG, {
      background: false,
      signal: input.signal,
      origin: "message",
    });
  }

  function invocationCorrelation(
    request: ChildRunRequest,
    background: boolean,
  ): Pick<InvocationCardProps, "parentTurnId" | "toolCallId" | "deliveryMode"> {
    const correlation: ExecutionReportCorrelation | undefined = request.reportCorrelation;
    if (
      !correlation?.callerTurnId ||
      !correlation.toolCallId ||
      correlation.callerThreadId !== request.parentThread.id ||
      correlation.callerTurnId !== request.parentTurnId ||
      correlation.cardBlockId !== null ||
      correlation.origin !== (request.kind === "spawn" ? "spawn" : "message") ||
      (request.kind === "message" && correlation.toolCallId !== request.toolCallId) ||
      correlation.deliveryMode !== (background ? "background_notification" : "direct")
    ) {
      throw new Error("Child invocation has invalid parent report correlation");
    }
    return {
      parentTurnId: correlation.callerTurnId,
      toolCallId: correlation.toolCallId,
      deliveryMode: correlation.deliveryMode,
    };
  }

  function runCardProps(
    request: ChildRunRequest,
    prepared: PreparedChild,
    correlation: Pick<InvocationCardProps, "parentTurnId" | "toolCallId" | "deliveryMode">,
  ): Extract<InvocationCardProps, { terminalAt: null }> {
    if (request.kind === "spawn") {
      return invocationCardProps({
        agent: request.agentSlug,
        agentName: invocationAgentName(prepared.resolvedSlug, prepared.child.agentName),
        name: request.name,
        correlation,
        childThreadId: prepared.child.id,
        execution: null,
        startedAt: new Date().toISOString(),
        terminalAt: null,
        ...(prepared.from
          ? {
              fromThreadId: prepared.from.threadId,
              fromThreadRef: prepared.from.ref,
              fromThreadTitle: prepared.from.title,
            }
          : {}),
      });
    }
    return invocationCardProps({
      agent: prepared.resolvedSlug,
      agentName: invocationAgentName(prepared.resolvedSlug, prepared.child.agentName),
      correlation,
      childThreadId: prepared.child.id,
      execution: null,
      startedAt: new Date().toISOString(),
      terminalAt: null,
    });
  }

  async function sendBackgroundMessage(
    request: ThreadMessageChildInput,
    target: Thread,
    warnings: string[],
  ): Promise<SpawnResult> {
    const notifiesCaller =
      target.kind === "subagent" && target.parentThreadId === request.parentThread.id;
    const parentTurn = await deps.repos.turns.findById(request.parentTurnId);
    const parentPayer = readTurnPayer(parentTurn);
    try {
      await deps.delivery.enqueue({
        threadId: target.id as ThreadId,
        intent: "message",
        provenance: {
          kind: "agent",
          threadId: request.parentThread.id as ThreadId,
          sender: { ref: request.parentThread.ref, title: request.parentThread.title },
          ...(notifiesCaller
            ? { notify: { turnId: request.parentTurnId, toolCallId: request.toolCallId } }
            : {}),
        },
        body: {
          kind: "text",
          text: request.prompt,
          ...(parentPayer ? { payer: parentPayer } : {}),
        },
        idempotencyKey: `thread-message:${request.toolCallId}`,
        sender: {
          threadId: request.parentThread.id as ThreadId,
          executionId: request.parentExecutionId,
        },
      });
    } catch (error) {
      if (error instanceof WakeRefusedError) return stoppedResult(error.refusal, target.ref);
      throw error;
    }
    const agentSlug =
      target.kind === "subagent"
        ? ((await deps.agentRevisions.readThreadBinding(target.id))?.revision?.slug ??
          GENERIC_SUBAGENT_SLUG)
        : target.kind;
    return {
      status: "background",
      ...(warnings.length ? { warnings } : {}),
      handle: target.ref ?? "",
      threadId: target.id,
      agentSlug,
      ...(target.title ? { name: target.title } : {}),
      notifiesCaller,
    };
  }

  async function runChild(
    requested: ChildRunRequest,
    options: ChildRunOptions,
  ): Promise<ChildRunResult> {
    const background = options.mode === "background";
    let request = requested;
    let preparing: () => Promise<PreparedChild | ChildRunResult>;
    if (request.kind === "message") {
      const authorized = await authorizeThreadMessage({
        callerThread: request.parentThread,
        targetRef: request.ref,
        threads: deps.repos.threads,
      });
      if (!authorized.ok) return { status: "error", error: authorized.error };
      const target = authorized.target;
      if (background) return sendBackgroundMessage(request, target, []);
      // Only the caller's own subagents can be waited on; any other chat still gets the message.
      if (!authorized.inSubtree) {
        return sendBackgroundMessage(request, target, [
          `${target.ref ?? request.ref} isn't one of your subagents, so the message was sent in the background and this call doesn't wait for a reply.`,
        ]);
      }
      request = {
        ...request,
        reportCorrelation: {
          callerThreadId: request.parentThread.id,
          callerTurnId: request.parentTurnId,
          toolCallId: request.toolCallId,
          cardBlockId: null,
          origin: "message",
          deliveryMode: "direct",
        },
      };
      const message = request;
      preparing = () => prepareForegroundMessage(message, target);
    } else {
      const spawn = request;
      preparing = () => prepareSpawn(spawn, background);
    }

    const correlation = invocationCorrelation(request, background);

    const prepared = await preparing().catch((error: unknown) => {
      if (error instanceof WakeRefusedError) return stoppedResult(error.refusal, null);
      throw error;
    });
    if ("status" in prepared || "issues" in prepared) {
      const reason =
        "issues" in prepared
          ? renderInvalidArguments("spawn", prepared.issues)
          : prepared.status === "error"
            ? prepared.error.message
            : null;
      if (reason !== null && request.kind === "spawn") {
        await persistInvocationCard(
          options.transcript,
          unadmittedInvocationFailureProps({
            agent: request.agentSlug,
            name: request.name,
            correlation,
            reason,
          }),
        );
      }
      return prepared;
    }

    const placement =
      request.kind === "spawn" && prepared.child.draftId
        ? { draftLabel: await deps.readDraftLabel(prepared.child.draftId) }
        : {};
    const cardProps = runCardProps(request, prepared, correlation);

    let admitted: TurnId | null = null;
    let runCard: Block | null = null;
    const onAdmitted = async (execution: TurnId, admittedAt: string) => {
      admitted = execution;
      await bindAdmittedInvocationCard({
        transcript: options.transcript,
        card: runCard,
        props: cardProps,
        execution,
        admittedAt,
      });
    };

    const parentTurn = await deps.repos.turns.findById(request.parentTurnId);
    const parentPayer = readTurnPayer(parentTurn);
    const driveInput = parentPayer ? { ...request, parentPayer } : request;

    if (background) {
      runCard = await persistInvocationCard(options.transcript, cardProps);
      if (driveInput.reportCorrelation && runCard) {
        driveInput.reportCorrelation = { ...driveInput.reportCorrelation, cardBlockId: runCard.id };
      }
      try {
        const childRun = await driver.admit(prepared, driveInput);
        await onAdmitted(childRun.handle.executionTurnId, childRun.admittedAt);
        driver.executeBackground(childRun);
        return {
          status: "background",
          ...placement,
          execution: childRun.handle.executionTurnId,
          handle: prepared.handle,
          threadId: prepared.child.id,
          agentSlug: prepared.resolvedSlug,
          ...(prepared.warnings ? { warnings: prepared.warnings } : {}),
          ...(prepared.name !== undefined ? { name: prepared.name } : {}),
        };
      } catch (error) {
        if (request.kind === "spawn" && !(error instanceof WakeRefusedError)) {
          await deps.repos.threads.updateSpawnLifecycle(prepared.child.id, {
            spawnStatus: "failed",
          });
        }
        if (!admitted) {
          await persistInvocationCard(
            options.transcript,
            unadmittedInvocationFailure(cardProps, readableFailureReason(error)),
            runCard,
          );
        }
        if (error instanceof WakeRefusedError)
          return stoppedResult(error.refusal, prepared.child.ref);
        if (isMeridianError(error)) return { status: "error", error };
        throw error;
      }
    }

    try {
      runCard = await persistInvocationCard(options.transcript, cardProps);
      if (driveInput.reportCorrelation && runCard) {
        driveInput.reportCorrelation = { ...driveInput.reportCorrelation, cardBlockId: runCard.id };
      }
      const childRun = await driver.admit(prepared, driveInput);
      await onAdmitted(childRun.handle.executionTurnId, childRun.admittedAt);
      const result = await driver.execute(childRun);
      return {
        ...result,
        ...placement,
        ...(prepared.warnings ? { warnings: prepared.warnings } : {}),
      };
    } catch (error) {
      if (!admitted) {
        await persistInvocationCard(
          options.transcript,
          unadmittedInvocationFailure(cardProps, readableFailureReason(error)),
          runCard,
        );
      }
      if (error instanceof WakeRefusedError)
        return stoppedResult(error.refusal, prepared.child.ref);
      if (isMeridianError(error)) return { status: "error", error };
      if (request.kind === "message" && error instanceof TurnStartConflictError) {
        return {
          status: "error",
          error: meridianErrorFromSystem(
            "thread_message_target_busy",
            "Child thread already has an active run",
          ),
        };
      }
      throw error;
    }
  }

  return { runChild };
}

function stoppedResult(refusal: WakeRefusal, handle: string | null): SpawnResult {
  return {
    status: "error",
    error: meridianErrorFromSystem(
      "thread_stopped",
      refusal === "sender_stopped"
        ? "This run was stopped, so nothing was sent or started."
        : `${handle ? `@${handle}` : "That thread"} was stopped, so the message wasn't sent.`,
    ),
  };
}

function readableFailureReason(error: unknown): string {
  if (error instanceof WakeRefusedError) return "Stopped before it started.";
  // Run admission refuses with a MeridianError value (credits_exhausted), not an Error.
  if (isMeridianError(error)) return error.message;
  if (error instanceof TurnStartConflictError) {
    return error.reason === "already_running"
      ? "Still working on its last task, so this message wasn't sent."
      : "The subagent could not start.";
  }
  return error instanceof Error && error.message.trim()
    ? error.message
    : "The subagent could not start.";
}
