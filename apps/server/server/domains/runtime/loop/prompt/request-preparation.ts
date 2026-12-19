import type { ProjectId, UserId } from "@meridian/contracts";
import type { McpBakedConnection } from "@meridian/contracts/mcp";
import type { DocumentId, ThreadId, TurnId } from "@meridian/contracts/runtime";
import type {
  Block,
  OrchestratorEvent,
  Thread,
  ThreadWorkBinding,
  Turn,
} from "@meridian/contracts/threads";
import { estimateRequestTokens, mediaKind, type Tool } from "@meridian-flow/runtime/gateway";
import type { RunnerKind } from "@meridian-flow/runtime/loop";
import { folderInstructionsLoader } from "../../../../shared/space-instructions.js";
import {
  activeCompaction,
  chatWrite,
  encodeMediaInclusionMetadata,
  type MediaContextBreak,
  nextTurnPosition,
  workUpdateMetadata,
} from "../../../threads/index.js";
import { contentForBlockInput, localBlockFromEvent } from "../block-helpers.js";
import {
  type CompactionDecision,
  type CompactionMode,
  CompactionPreparationError,
  decideCompaction,
} from "../compaction/decision.js";
import { projectActiveHistory } from "../compaction/index.js";
import { hasUncompactedCompactionNotes, prepareCompactionNotes } from "../compaction/notes-step.js";
import { createLocalTurn } from "../controls/local-turn.js";
import { LOOP_RUNNER } from "../controls/thread-setup.js";
import { toolUpdateTurn } from "../execution/tool-updates.js";
import {
  frontierLookup,
  modelContextBlockIds,
  shownInstructionsLookup,
} from "../lifecycle/frontier-recording.js";
import type { ControlMessage } from "../lifecycle/next-inbox-work.js";
import type { OrchestratorDeps, OrchestratorRepositories } from "../lifecycle/orchestrator.js";
import {
  deriveTurnRoute,
  flowCreditsPayer,
  resumedClaudeSessionStart,
  type TurnPayer,
} from "../lifecycle/runner-selection.js";
import { createPrefixCacheStateService } from "../prefix-cache-state.js";
import { systemUpdate } from "../system-update.js";
import type { CompactionMediaProjectionMode, MediaInclusionDecision } from "./media-context.js";
import {
  loadReferenceReads,
  NO_REFERENCE_EVIDENCE,
  type ReferenceEvidence,
} from "./reference-context.js";
import {
  type AssembledNextTurnContext,
  type AssembleNextTurnContextInput,
  lazyThreadModel,
  prepareNextTurnContext,
  renderPreparedTurnContext,
} from "./turn-context-assembly.js";

export type PrepareRequestInput = {
  inRunContinuation?: boolean;
  allowPromptRebake?: boolean;
  deps: OrchestratorDeps;
  thread: Thread;
  threadId: ThreadId;
  referenceTurnId: TurnId;
  currentTurnId: TurnId;
  turns: Turn[];
  blocks: Block[];
  payer: TurnPayer | null;
  baseTools?: Tool[];
  agentContext?: AssembleNextTurnContextInput["agentContext"];
  readReferences?: boolean;
  skipCompaction?: boolean;
  compactionOverflow?: boolean;
  mediaProjectionMode?: CompactionMediaProjectionMode;
  controlMessageId?: string;
  instructions?: string;
  control?: ControlMessage | null;
  workBinding?: import("@meridian/contracts/threads").ThreadWorkBinding;
  pinnedRequestTurnIds?: ReadonlySet<string>;
  promptBakes?: OrchestratorRepositories["promptBakes"];
  signal?: AbortSignal;
};
export type PreparedRequest = {
  turns: Turn[];
  blocks: Block[];
  assembled: AssembledNextTurnContext;
  events: OrchestratorEvent[];
  compaction: CompactionDecision;
  evidence: ReferenceEvidence;
  addedConnections?: McpBakedConnection[];
};

export async function prepareRequestContext(input: PrepareRequestInput): Promise<PreparedRequest> {
  const control = input.control;
  const compact = control?.body.kind === "compact" ? { id: control.id, body: control.body } : null;
  return prepareBaseRequest({
    ...input,
    controlMessageId: compact?.id ?? input.controlMessageId,
    instructions: compact?.body.instructions ?? input.instructions,
  });
}

async function prepareBaseRequest(input: PrepareRequestInput): Promise<PreparedRequest> {
  let creditedIds: string[] | undefined;
  const requestCreditedIds = () =>
    (creditedIds ??= [
      ...projectActiveHistory(input.turns, input.blocks, input.thread).creditedBlockIds,
    ]);
  const { blocks, events, evidence } =
    input.readReferences === false
      ? { blocks: input.blocks, events: [], evidence: NO_REFERENCE_EVIDENCE }
      : await prepareReferenceReads({
          deps: input.deps,
          thread: input.thread,
          threadId: input.threadId,
          userTurnId: input.referenceTurnId,
          assistantTurnId: input.currentTurnId,
          turns: input.turns,
          blocks: input.blocks,
          payer: input.payer,
          turnRole: input.controlMessageId !== undefined ? "compaction" : "assistant",
          ...(input.workBinding ? { workBinding: input.workBinding } : {}),
          creditedIds: requestCreditedIds,
          signal: input.signal,
        });
  const assemblyInput: AssembleNextTurnContextInput = {
    thread: input.thread,
    turns: input.turns,
    blocks,
    agentRevisions: input.deps.agentRevisions,
    agentCatalog: input.deps.agentCatalog,
    agentContext: input.agentContext,
    threads: input.deps.repos.threads,
    toolRegistry: input.deps.toolRegistry,
    gateway: input.deps.gateway,
    openrouterGateway: input.deps.openrouterGateway,
    modelMaker: input.deps.modelMaker,
    payer: input.payer,
    promptHintsFor: input.deps.promptHintsFor,
    compactionPolicyFor: input.deps.compactionPolicyFor,
    mediaResolver: input.deps.mediaResolver,
    ...(input.workBinding ? { workBinding: input.workBinding } : {}),
    mediaLinkWindowSeconds: input.deps.mediaLinkWindowSeconds,
    mediaInclusions: input.deps.repos.mediaInclusions,
    mediaProjectionMode: input.mediaProjectionMode,
    signal: input.signal,
    baseTools: input.baseTools ?? input.deps.toolExecutor.getDefinitions?.(),
    promptBakes: input.promptBakes ?? input.deps.repos.promptBakes,
    persistBake: false,
    allowPromptRebake: input.allowPromptRebake,
    bakeInitialPrompt: input.deps.repos.threads.bakeInitialPrompt.bind(input.deps.repos.threads),
    workContext: input.deps.workContext,
    connections: input.deps.connections,
    eventSink: input.deps.eventSink,
    persistMediaProjection: async (projection) => {
      const updates = buildMediaProjectionEvents({
        threadId: input.threadId,
        afterTurnId: projection.afterTurnId,
        afterTurnPosition: projection.afterTurnPosition,
        mediaProjectionMode: projection.mediaProjectionMode,
        decisions: projection.decisions,
        breaks: projection.breaks,
      });
      events.push(...updates.events);
      return { turns: updates.turns, blocks: updates.blocks };
    },
  };
  const prepared = await prepareNextTurnContext(assemblyInput);
  let assembled = renderPreparedTurnContext(prepared);
  const trigger = assembled.compactionTrigger;
  const baseline =
    trigger === null || input.skipCompaction || assembled.pendingBake !== undefined
      ? null
      : await createPrefixCacheStateService({ repos: input.deps.repos }).reusableResponseFor({
          threadId: input.threadId,
          model: assembled.resolvedModel,
          knownLocalTurns: input.turns,
        });
  const compactionNeeded =
    !input.skipCompaction &&
    (input.controlMessageId !== undefined || input.compactionOverflow === true || trigger !== null);
  let compaction: CompactionDecision = { kind: "generate" };
  if (compactionNeeded) {
    const threadModel = assembled.resolvedModel;
    if (!threadModel?.tokenizer || !trigger) {
      throw new Error("Cannot estimate compaction without the resolved thread model tokenizer");
    }
    const tokenizer = threadModel.tokenizer;
    const measure = (context: AssembledNextTurnContext) =>
      estimateRequestTokens({ request: context.generateRequest, baseline, tokenizer });
    const requestTokens = measure(assembled);
    const latest = activeCompaction(input.turns);
    const since = input.turns.filter((turn) => !latest || turn.position > latest.position);
    const hasWrapUpMarker = hasUncompactedCompactionNotes(input.turns);
    const mode: CompactionMode = input.controlMessageId
      ? {
          kind: "manual",
          controlMessageId: input.controlMessageId,
          ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
        }
      : input.compactionOverflow
        ? { kind: "overflow" }
        : { kind: "auto", wrapUpDue: hasWrapUpMarker && !input.inRunContinuation };

    if (
      mode.kind === "auto" &&
      hasWrapUpMarker &&
      input.inRunContinuation &&
      requestTokens <= trigger.compactThresholdTokens
    ) {
      compaction = { kind: "generate" };
    } else {
      compaction = decideCompaction({
        request: assembled.generateRequest,
        activeHistory: assembled.activeHistory,
        turns: [...input.turns, ...assembled.preparationUpdates.turns],
        blocks: [...blocks, ...assembled.preparationUpdates.blocks],
        triggerTokens: trigger.warnThresholdTokens,
        tailBudgetBaseTokens: trigger.compactThresholdTokens,
        fitLimitTokens: trigger.hardFitLimitTokens,
        mode,
        pinnedRequestTurnIds: input.pinnedRequestTurnIds,
        tokenizer,
        tokensBefore: requestTokens,
      });
      if (compaction.kind === "too_large") {
        throw new CompactionPreparationError("context_too_large");
      } else if (mode.kind === "auto" && compaction.kind === "compact" && !hasWrapUpMarker) {
        const answeredTurns = new Set(
          input.blocks.filter((block) => block.responseId !== null).map((block) => block.turnId),
        );
        const responded = since.some(
          (turn) => turn.role === "assistant" && answeredTurns.has(turn.id),
        );
        if (responded) {
          const marker = prepareCompactionNotes({
            threadId: input.threadId,
            turns: [...input.turns, ...assembled.preparationUpdates.turns],
          });
          const candidate = renderPreparedTurnContext({
            ...prepared,
            activeHistory: {
              turns: [...prepared.activeHistory.turns, ...marker.turns],
              blocks: [...prepared.activeHistory.blocks, ...marker.blocks],
            },
            preparationUpdates: {
              turns: [...assembled.preparationUpdates.turns, ...marker.turns],
              blocks: [...assembled.preparationUpdates.blocks, ...marker.blocks],
            },
          });
          if (measure(candidate) <= trigger.compactThresholdTokens) {
            assembled = candidate;
            events.push(...marker.events);
            compaction = { kind: "generate" };
          }
        }
      }
    }
  }

  const update = assembled.pendingToolUpdate;
  if (update && compaction.kind === "generate") {
    const { turn, block } = toolUpdateTurn(
      input.threadId,
      input.currentTurnId,
      assembled.preparationUpdates.turns.at(-1) ?? input.turns.at(-1) ?? null,
      update,
    );
    const localBlock = localBlockFromEvent(block);
    assembled = renderPreparedTurnContext({
      ...prepared,
      held: update.surface,
      pendingToolUpdate: undefined,
      activeHistory: {
        turns: [...assembled.activeHistory.turns, turn],
        blocks: [...assembled.activeHistory.blocks, localBlock],
      },
      preparationUpdates: {
        turns: [...assembled.preparationUpdates.turns, turn],
        blocks: [...assembled.preparationUpdates.blocks, localBlock],
      },
    });
    events.push({ type: "turn.created", turn }, { type: "block.upserted", block });
  }

  const workspaceUpdate = input.inRunContinuation ? undefined : assembled.pendingWorkspaceUpdate;
  if (workspaceUpdate && compaction.kind === "generate") {
    const connections =
      (assembled.held.connectionGrant.call || assembled.held.connectionGrant.describe) &&
      assembled.held.connections.length > 0
        ? assembled.held.connections.map((connection) => connection.name)
        : undefined;
    const text = await input.deps.workContext.renderWorkspace({
      threadId: input.threadId,
      workBinding: workspaceUpdate.binding,
      connections,
    });
    const prev = assembled.preparationUpdates.turns.at(-1) ?? input.turns.at(-1) ?? null;
    const turn = {
      ...createLocalTurn({
        threadId: input.threadId,
        position: nextTurnPosition(prev),
        prevTurnId: (prev?.id as TurnId | undefined) ?? null,
        role: "system",
        origin: "system",
        status: "complete",
        metadata: workUpdateMetadata(workspaceUpdate.binding),
      }),
      completedAt: new Date().toISOString(),
    };
    const block = contentForBlockInput({
      id: turn.id,
      turnId: turn.id,
      blockType: "text",
      textContent: text,
      sequence: 0,
      status: "complete",
    });
    const localBlock = localBlockFromEvent(block);
    assembled = renderPreparedTurnContext({
      ...prepared,
      held: assembled.held,
      workBinding: workspaceUpdate.binding,
      pendingToolUpdate: undefined,
      pendingWorkspaceUpdate: undefined,
      activeHistory: {
        turns: [...assembled.activeHistory.turns, turn],
        blocks: [...assembled.activeHistory.blocks, localBlock],
      },
      preparationUpdates: {
        turns: [...assembled.preparationUpdates.turns, turn],
        blocks: [...assembled.preparationUpdates.blocks, localBlock],
      },
    });
    events.push({ type: "turn.created", turn }, { type: "block.upserted", block });
  }

  return {
    ...assembled.preparationUpdates,
    addedConnections: compaction.kind === "generate" ? update?.addedConnections : undefined,
    assembled,
    events,
    compaction,
    evidence,
  };
}

export async function prepareReferenceReads(input: {
  deps: OrchestratorDeps;
  thread: Thread;
  threadId: ThreadId;
  userTurnId: string;
  assistantTurnId: string;
  turns: readonly Turn[];
  blocks: readonly Block[];
  /** All active blocks on the branch when `blocks` is only the adopted turn's blocks. */
  contextBlocks?: readonly Block[];
  workBinding?: ThreadWorkBinding;
  payer?: TurnPayer | null;
  runner?: RunnerKind;
  turnRole?: Turn["role"];
  creditedIds: () => readonly string[] | Promise<readonly string[]>;
  signal?: AbortSignal;
}): Promise<{ blocks: Block[]; events: OrchestratorEvent[]; evidence: ReferenceEvidence }> {
  const correlation = {
    threadId: input.threadId,
    turnId: input.assistantTurnId,
  };
  const model = lazyThreadModel({
    thread: input.thread,
    agentRevisions: input.deps.agentRevisions,
    agentCatalog: input.deps.agentCatalog,
    gateway: input.deps.gateway,
  });
  const contextBlocks = input.contextBlocks ?? input.blocks;
  const spaceInstructions = input.deps.spaceInstructions;
  const shownLookup = spaceInstructions
    ? shownInstructionsLookup(
        input.deps,
        async () => {
          const runner =
            input.runner ??
            (input.deps.hostedHarness
              ? input.deps.hostedHarness.resolveRunner({
                  threadKind: input.thread.kind,
                  turnRole: input.turnRole ?? "assistant",
                  route: deriveTurnRoute(
                    input.payer ?? flowCreditsPayer(),
                    (await model())?.id,
                    input.deps.modelMaker,
                  ),
                })
              : LOOP_RUNNER);
          if (runner === "claude") {
            const sessionStartTurnId = await resumedClaudeSessionStart({
              turns: input.turns,
              userId: input.thread.userId as UserId,
              repos: input.deps.repos,
              hostedHarness: input.deps.hostedHarness,
            });
            return modelContextBlockIds({
              runner: "claude",
              turns: input.turns,
              sessionStartTurnId,
              blocks: contextBlocks,
            });
          }
          return modelContextBlockIds({
            runner: "loop",
            turns: input.turns,
            blocks: contextBlocks,
            creditedIds: await input.creditedIds(),
          });
        },
        correlation,
      )
    : undefined;
  const { blocks: loaded, evidence } = await loadReferenceReads({
    blocks: input.blocks,
    userTurnId: input.userTurnId,
    threadId: input.threadId,
    assistantTurnId: input.assistantTurnId,
    reader: input.deps.referenceReader,
    model,
    signal: input.signal,
    recordingFrontier: frontierLookup(input.deps, input.creditedIds, correlation),
    ...(spaceInstructions && shownLookup
      ? {
          loadFolderInstructions: async (target, seenInTurn) => {
            const loaded = await folderInstructionsLoader(
              spaceInstructions,
              {
                spaceId: input.thread.projectId as ProjectId,
                userId: input.thread.userId as UserId,
                draftId: chatWrite(input.workBinding ?? input.thread).draftId,
              },
              async (candidateIds) => {
                const persisted = await shownLookup(candidateIds);
                const merged = new Set<DocumentId>(persisted);
                for (const id of candidateIds) {
                  if (seenInTurn.has(id)) merged.add(id);
                }
                return merged;
              },
            )([{ documentId: target.documentId, uri: target.uri, marksSelfShown: true }]);
            return {
              ...(loaded.section ? { text: systemUpdate(loaded.section) } : {}),
              seenIds: loaded.seenIds,
            };
          },
        }
      : {}),
  });
  if (loaded.length === 0) return { blocks: [...input.blocks], events: [], evidence };
  const events = loaded.map((block) => ({
    type: "block.upserted" as const,
    block: contentForBlockInput({
      id: block.id,
      turnId: block.turnId as TurnId,
      responseId: block.responseId,
      blockType: block.blockType,
      sequence: block.sequence,
      content: block.content,
      status: "complete",
    }),
  }));
  const updatedById = new Map(loaded.map((block) => [block.id, block]));
  return {
    blocks: input.blocks.map((block) => updatedById.get(block.id) ?? block),
    events,
    evidence,
  };
}

function buildMediaProjectionEvents(input: {
  threadId: ThreadId;
  afterTurnId: TurnId | null;
  afterTurnPosition: number | null;
  mediaProjectionMode?: CompactionMediaProjectionMode;
  decisions: readonly MediaInclusionDecision[];
  breaks: readonly MediaContextBreak[];
}): { turns: Turn[]; blocks: Block[]; events: OrchestratorEvent[] } {
  const turns: Turn[] = [];
  const blocks: Block[] = [];
  const events: OrchestratorEvent[] = [];
  let decisionTurnId = input.afterTurnId;
  if (input.breaks.length > 0) {
    if (input.afterTurnPosition === null)
      throw new Error("Media context break has no prior position");
    const turn = createLocalTurn({
      threadId: input.threadId,
      position: nextTurnPosition({ position: input.afterTurnPosition }),
      prevTurnId: input.afterTurnId,
      role: "system",
      origin: "system",
      status: "complete",
      metadata: encodeMediaInclusionMetadata(input.breaks),
    });
    const block = contentForBlockInput({
      id: turn.id,
      turnId: turn.id,
      blockType: "text",
      sequence: 0,
      textContent: mediaContextBreakText(input.breaks),
      status: "complete",
    });
    turns.push(turn);
    blocks.push(localBlockFromEvent(block));
    decisionTurnId = turn.id;
    events.push({ type: "turn.created", turn }, { type: "block.upserted", block });
  }
  if (input.decisions.length > 0 && !decisionTurnId) {
    throw new Error("Media inclusion decisions require a deciding turn");
  }
  for (const { blockId, partIndex, included, decidedByCompaction } of input.decisions) {
    const decidingTurnId = decidedByCompaction
      ? input.mediaProjectionMode?.decidingTurnId
      : decisionTurnId;
    if (!decidingTurnId) throw new Error("Media inclusion decision has no deciding turn");
    events.push({
      type: "media.inclusion_decided",
      threadId: input.threadId,
      blockId,
      partIndex,
      decisionTurnId: decidingTurnId as TurnId,
      included,
    });
  }
  return { turns, blocks, events };
}

function mediaContextBreakText(breaks: readonly MediaContextBreak[]): string {
  const lines = [
    "Media context changed.",
    ...breaks.map((entry) =>
      entry.reason === "budget_eviction"
        ? `Removed the ${mediaKind(entry.mediaType) ?? "file"} ${entry.uri} to stay within the model's media limits.`
        : entry.reason === "asset_unavailable"
          ? `The model request no longer includes the ${mediaKind(entry.mediaType) ?? "file"} ${entry.uri} because it is unavailable.`
          : `The model could not include the ${mediaKind(entry.mediaType) ?? "file"} ${entry.uri} because it is unavailable.`,
    ),
  ];
  return lines.join("\n");
}
