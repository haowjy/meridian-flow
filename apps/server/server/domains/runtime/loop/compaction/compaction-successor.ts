import { splitDocumentFile } from "@meridian/agent-edit/integration";
import type { DocumentId, ProjectId, ThreadId, TurnId, UserId } from "@meridian/contracts/runtime";
import type { Block, JsonObject, Thread, Turn } from "@meridian/contracts/threads";
import type { TokenizerFamily } from "@meridian-flow/runtime/gateway";
import { formatFolderInstructionsSection } from "../../../../shared/space-instructions.js";
import { emitEvent, unknownToEventPayload } from "../../../observability/index.js";
import {
  bakedToolSurface,
  chatWrite,
  compactionFailureMetadata,
  orderTurnsByPosition,
  promptEpochMetadata,
  turnFailedCopy,
} from "../../../threads/index.js";
import type { SummaryOutcome } from "../../ports/conversation-summarizer.js";
import { resolveAgentThreadTurnContext } from "../../tools/agent-thread-context.js";
import type { DocumentTextPolicy } from "../../tools/document-text.js";
import { contentForBlockInput, localBlockFromEvent } from "../block-helpers.js";
import type { DeliveryBoundary, DeliveryBoundarySelection } from "../delivery/runtime-delivery.js";
import { beginPromptEpoch } from "../lifecycle/begin-prompt-epoch.js";
import type { OrchestratorDeps } from "../lifecycle/orchestrator.js";
import type { TurnPayer } from "../lifecycle/runner-selection.js";
import { persistAndAppendEvents } from "../persistence.js";
import type { InboxDrain } from "../prompt/inbox-context.js";
import { mediaUnitKey, mediaUnits } from "../prompt/media-context.js";
import {
  NO_REFERENCE_EVIDENCE,
  type ReferenceEvidence,
  recordReferenceEvidence,
  referenceReadText,
} from "../prompt/reference-context.js";
import { prepareRequestContext } from "../prompt/request-preparation.js";
import {
  type AssembledNextTurnContext,
  composeLivePromptBake,
} from "../prompt/turn-context-assembly.js";
import { type RunLoopInput, UnsettledPlaceholderError } from "../run-turn-port.js";
import { systemUpdate } from "../system-update.js";
import { queryCompactionRevisions } from "./compaction-revisions.js";
import {
  type CompactionDecision,
  CompactionFailureError,
  type CompactionFailureOutcome,
  compactionFailureDiagnosticMessage,
  compactionFailureFrom,
  compactionFailureMeridianError,
  summaryCompactionFailure,
} from "./decision.js";
import { collectRecordedDocuments, planModelElisions } from "./elide.js";
import {
  chooseImportantFiles,
  documentsSection,
  importantFileCandidates,
  parseImportantFiles,
  readInputLabel,
  reshowBudgetTokens,
} from "./important-files.js";
import { estimateRequestTokens, type ProjectedActiveHistory } from "./index.js";

type Decision = Extract<CompactionDecision, { kind: "compact" }>;
export type PreparedCompaction =
  | { kind: "failed"; failure: CompactionFailureOutcome }
  | {
      kind: "usable";
      metadata: JsonObject;
      composition: Awaited<ReturnType<typeof composeLivePromptBake>>;
      refreshedBinding: Awaited<ReturnType<OrchestratorDeps["agentCatalog"]["refreshBinding"]>>;
      summaryBlock: ReturnType<typeof contentForBlockInput>;
      reshown: ReshownDocuments;
      tokensAfter: number;
      model: string;
      decision: Decision;
      assemble: (
        turns: Turn[],
        blocks: Block[],
        selection?: DeliveryBoundarySelection,
      ) => ReturnType<typeof prepareRequestContext>;
    };

interface ReshownDocuments {
  blocks: ReturnType<typeof contentForBlockInput>[];
  evidence: ReferenceEvidence;
  fullyReshownDocumentIds: ReadonlySet<string>;
  labels: string[];
}

const NO_RESHOWN: ReshownDocuments = {
  blocks: [],
  evidence: NO_REFERENCE_EVIDENCE,
  fullyReshownDocumentIds: new Set(),
  labels: [],
};

function estimateContextTokens(context: AssembledNextTurnContext) {
  const tokenizer = context.resolvedModel?.tokenizer;
  if (!tokenizer)
    throw new CompactionFailureError({ reason: "compaction_failed", phase: "initial_prepare" });
  const tokens = estimateRequestTokens({
    request: context.generateRequest,
    baseline: null,
    tokenizer,
  });
  return { tokens, tokenizer };
}

async function reshowImportantFiles(args: {
  deps: OrchestratorDeps;
  input: RunLoopInput;
  thread: Thread;
  placeholder: Turn;
  allTurns: Turn[];
  allBlocks: Block[];
  policies: (name: string) => DocumentTextPolicy | undefined;
  budgetTokens: number;
  tokenizer: TokenizerFamily;
  listedLines: readonly string[];
}): Promise<ReshownDocuments> {
  const { deps, input, thread, placeholder, allBlocks } = args;
  const blocksByTurn = new Map<string, Block[]>();
  for (const block of allBlocks) {
    const blocks = blocksByTurn.get(block.turnId) ?? [];
    blocks.push(block);
    blocksByTurn.set(block.turnId, blocks);
  }
  const history = orderTurnsByPosition(args.allTurns).map((turn) => ({
    turn,
    blocks: blocksByTurn.get(turn.id) ?? [],
  }));
  const { candidates, unknownUriCount } = importantFileCandidates(
    collectRecordedDocuments(history, args.policies),
    args.listedLines,
  );
  if (unknownUriCount > 0) {
    emitEvent(deps.eventSink, {
      level: "debug",
      source: "runtime.compaction",
      name: "important_file.unknown_uris",
      correlation: { threadId: input.threadId, turnId: placeholder.id },
      payload: { count: unknownUriCount },
    });
  }
  const epochShownIds = new Set<DocumentId>();
  const kept = await chooseImportantFiles({
    candidates,
    budgetTokens: args.budgetTokens,
    tokenizer: args.tokenizer,
    read: async (reference, readInput) => {
      input.signal?.throwIfAborted();
      try {
        const read = await deps.referenceReader.read(reference, {
          threadId: input.threadId,
          turnId: placeholder.id,
          ...(input.signal ? { signal: input.signal } : {}),
          recordingFrontier: async () => null,
          input: readInput,
        });
        input.signal?.throwIfAborted();
        if (!read.evidence) return null;
        let instructionsText: string | undefined;
        let seenInstructionIds: readonly DocumentId[] = [];
        if (deps.spaceInstructions) {
          const workBinding = placeholder.workId
            ? { workId: placeholder.workId, draftId: placeholder.draftId }
            : undefined;
          const attached = await deps.spaceInstructions.readForTargets({
            spaceId: thread.projectId as ProjectId,
            userId: thread.userId as UserId,
            draftId: chatWrite(workBinding ?? thread).draftId,
            targets: [
              {
                documentId: reference.documentId as DocumentId,
                uri: reference.uri,
                marksSelfShown: true,
              },
            ],
            alreadyShown: async (candidateIds) =>
              new Set(candidateIds.filter((id) => epochShownIds.has(id))),
          });
          if (attached.instructions.length > 0) {
            instructionsText = systemUpdate(formatFolderInstructionsSection(attached.instructions));
          }
          seenInstructionIds = attached.seenIds;
        }
        return {
          ...read,
          text: referenceReadText(read.result),
          ...(instructionsText ? { instructionsText } : {}),
          seenInstructionIds,
        };
      } catch (error) {
        if (input.signal?.aborted) throw error;
        emitEvent(deps.eventSink, {
          level: "warn",
          source: "runtime.compaction",
          name: "important_file.read_failed",
          correlation: { threadId: input.threadId, turnId: placeholder.id },
          payload: unknownToEventPayload(error),
        });
        return null;
      }
    },
    onKeep: ({ read }) => {
      for (const id of read.seenInstructionIds) epochShownIds.add(id);
    },
  });
  const blocks = kept.map(({ reference, input: readInput, read }, index) =>
    contentForBlockInput({
      turnId: placeholder.id,
      blockType: "text",
      sequence: index + 1,
      status: "complete",
      content: {
        ...reference,
        read: {
          result: read.result,
          revision: read.revision,
          input: readInput,
          ...(read.instructionsText ? { instructionsText: read.instructionsText } : {}),
        },
      },
    }),
  );
  return {
    blocks,
    evidence: {
      shown: kept.flatMap(({ read }) => read.evidence?.shown ?? []),
      frontiers: kept.flatMap(({ read }, index) =>
        read.evidence?.frontier || read.evidence?.names || read.seenInstructionIds.length > 0
          ? [
              {
                sourceBlockId: blocks[index]?.id as string,
                ...(read.evidence?.frontier ? { frontier: read.evidence.frontier } : {}),
                ...(read.evidence?.names ? { names: read.evidence.names } : {}),
                ...(read.seenInstructionIds.length > 0
                  ? { instructions: read.seenInstructionIds }
                  : {}),
              },
            ]
          : [],
      ),
    },
    fullyReshownDocumentIds: new Set(
      kept
        .filter(
          ({ input }) =>
            input.in === undefined &&
            input.around === undefined &&
            input.version === undefined &&
            (input.format === undefined || input.format === "full") &&
            splitDocumentFile(input.path).fragment === undefined,
        )
        .flatMap(({ reference }) => (reference.kind === "document" ? [reference.documentId] : [])),
    ),
    labels: kept.map(({ input }) => readInputLabel(input)),
  };
}

export async function prepareCompactionSuccessor(args: {
  deps: OrchestratorDeps;
  input: RunLoopInput;
  thread: Thread;
  placeholder: Turn;
  payer: TurnPayer;
  allTurns: Turn[];
  allBlocks: Block[];
  decision: Decision;
  outcome: SummaryOutcome;
  projection: ProjectedActiveHistory;
}): Promise<PreparedCompaction> {
  const {
    deps,
    input,
    thread,
    placeholder,
    payer,
    allTurns,
    allBlocks,
    decision,
    outcome,
    projection,
  } = args;
  if (decision.refusal)
    return {
      kind: "failed",
      failure: {
        reason: decision.refusal,
        phase: "initial_prepare",
      },
    };
  if (outcome.kind !== "complete")
    return {
      kind: "failed",
      failure: summaryCompactionFailure(
        outcome.kind === "failed" ? outcome.rejectionReason : undefined,
      ),
    };
  const parsed = parseImportantFiles(outcome.text);
  if (!parsed.summary) return { kind: "failed", failure: summaryCompactionFailure("empty_text") };
  try {
    const policies = (name: string) => deps.toolRegistry.getRegistration(name)?.documentText;
    const recorded = collectRecordedDocuments(decision.plan.retainedSuffix, policies);
    const current = await queryCompactionRevisions({
      threadId: input.threadId,
      recorded,
      revisions: deps.documentRevisions,
    });
    const refreshedBinding = await deps.agentCatalog
      .refreshBinding(thread.userId, thread.projectId, thread)
      .catch((error: unknown) => {
        if (input.signal?.aborted) throw error;
        emitEvent(deps.eventSink, {
          level: "warn",
          source: "runtime.compaction",
          name: "binding_refresh.failed",
          correlation: { threadId: input.threadId, turnId: placeholder.id },
          payload: unknownToEventPayload(error),
        });
        return undefined;
      });
    const successorDeps = refreshedBinding
      ? {
          ...deps,
          agentRevisions: {
            ...deps.agentRevisions,
            readThreadBinding: async (threadId: string) =>
              threadId === thread.id
                ? refreshedBinding
                : deps.agentRevisions.readThreadBinding(threadId),
          },
        }
      : deps;
    const contextInput = {
      thread,
      agentRevisions: successorDeps.agentRevisions,
      agentCatalog: deps.agentCatalog,
      threads: deps.repos.threads,
      toolRegistry: deps.toolRegistry,
      baseTools: input.tools ?? deps.toolExecutor.getDefinitions?.(),
      workContext: deps.workContext,
      connections: deps.connections,
      ...(placeholder.workId
        ? { workBinding: { workId: placeholder.workId, draftId: placeholder.draftId } }
        : {}),
    };
    const agentContext = await resolveAgentThreadTurnContext(contextInput);
    const composition = await composeLivePromptBake(contextInput, agentContext);
    const historyReadable = Object.hasOwn(
      bakedToolSurface(composition.bakeContent).builtins,
      "thread_history",
    );
    const provisionalBakeId = crypto.randomUUID();
    const blockInput = {
      turnId: placeholder.id,
      blockType: "custom" as const,
      sequence: 0,
      status: "complete" as const,
    };
    const props = {
      model: outcome.model,
      excludedTurnCount: projection.turns.filter(
        (turn) =>
          turn.role !== "compaction" &&
          allTurns.some((raw) => raw.id === turn.id) &&
          !decision.plan.retainedSuffix.some((slice) => slice.turn.id === turn.id),
      ).length,
      tokensBefore: decision.tokensBefore,
    };
    const stage = (reshown: ReshownDocuments) => {
      const summary = [parsed.summary, documentsSection(reshown.labels)]
        .filter(Boolean)
        .join("\n\n");
      const projectedSummary = localBlockFromEvent(
        contentForBlockInput({
          ...blockInput,
          content: { kind: "compaction", props: { ...props, summary, tokensAfter: 0 } },
        }),
      );
      const elisions = planModelElisions({
        retainedSuffix: decision.plan.retainedSuffix,
        recorded,
        current,
        reshown: reshown.fullyReshownDocumentIds,
        policies,
      });
      const metadata = { ...(placeholder.metadata as JsonObject), elisions, historyReadable };
      const provisional = {
        ...placeholder,
        status: "complete" as const,
        promptBakeId: provisionalBakeId,
        metadata: promptEpochMetadata(metadata),
      };
      const assemble = (
        lateTurns: Turn[],
        lateBlocks: Block[],
        selection?: DeliveryBoundarySelection,
      ) =>
        prepareRequestContext({
          deps: successorDeps,
          thread,
          threadId: input.threadId,
          referenceTurnId: placeholder.id,
          currentTurnId: placeholder.id,
          turns: [
            ...allTurns.map((turn) => (turn.id === placeholder.id ? provisional : turn)),
            ...lateTurns,
          ],
          blocks: [
            ...allBlocks,
            projectedSummary,
            ...reshown.blocks.map(localBlockFromEvent),
            ...lateBlocks,
          ],
          payer,
          baseTools: contextInput.baseTools,
          readReferences: false,
          skipCompaction: true,
          mediaProjectionMode: {
            kind: "compaction",
            candidates: new Set(
              decision.plan.retainedSuffix.flatMap(({ blocks }) =>
                blocks.flatMap((block) =>
                  mediaUnits(block).map((unit) => mediaUnitKey(block.id, unit.partIndex)),
                ),
              ),
            ),
            decidingTurnId: placeholder.id as TurnId,
          },
          pinnedRequestTurnIds: new Set(selection?.outstanding.map((row) => row.id)),
          signal: input.signal,
          promptBakes: {
            ...deps.repos.promptBakes,
            findById: async (id) =>
              id === provisionalBakeId
                ? {
                    id,
                    ownerThreadId: thread.id,
                    ...composition.bakeContent,
                    createdAt: new Date().toISOString(),
                  }
                : deps.repos.promptBakes.findById(id),
          },
        });
      return { metadata, reshown, assemble, summary };
    };
    let staged = stage(NO_RESHOWN);
    const base = await staged.assemble([], []);
    const baseEstimate = estimateContextTokens(base.assembled);
    let tokensAfter = baseEstimate.tokens;
    const reshown = await reshowImportantFiles({
      ...args,
      policies,
      listedLines: parsed.listedLines,
      tokenizer: baseEstimate.tokenizer,
      budgetTokens: reshowBudgetTokens({
        triggerTokens: base.assembled.compactionTrigger?.warnThresholdTokens ?? null,
        baseTokens: tokensAfter,
      }),
    });
    if (reshown.blocks.length > 0) {
      staged = stage(reshown);
      tokensAfter = estimateContextTokens((await staged.assemble([], [])).assembled).tokens;
    }
    const summaryBlock = contentForBlockInput({
      ...blockInput,
      content: { kind: "compaction", props: { ...props, summary: staged.summary, tokensAfter } },
    });
    return {
      kind: "usable",
      metadata: staged.metadata,
      composition,
      refreshedBinding,
      summaryBlock,
      reshown: staged.reshown,
      tokensAfter,
      model: outcome.model,
      decision,
      assemble: staged.assemble,
    };
  } catch (error) {
    if (input.signal?.aborted) throw error;
    return { kind: "failed", failure: compactionFailureFrom(error, "initial_prepare") };
  }
}

export async function prepareCompactionContext(
  drain: InboxDrain,
  prepared: PreparedCompaction | undefined,
  selection: DeliveryBoundarySelection,
) {
  if (!prepared) throw new Error("Missing prepared compaction");
  if (prepared.kind === "failed") throw new CompactionFailureError(prepared.failure);
  const next = await prepared.assemble(drain.turns, drain.blocks, selection);
  return {
    events: next.events,
    turns: next.turns,
    blocks: next.blocks,
    requiresSplit: true,
    context: next.assembled,
  };
}

export async function completeCompactionCurrent(input: {
  deps: OrchestratorDeps;
  threadId: ThreadId;
  placeholder: Turn;
  prepared: PreparedCompaction | undefined;
  failure: unknown;
  settleResponses: () => Promise<void>;
}): Promise<{ turn: Turn; blocks: Block[] }> {
  const { deps, threadId, placeholder, prepared } = input;
  await input.settleResponses();
  const settled = await deps.repos.turns.findById(placeholder.id);
  if (!settled) throw new Error("Compaction placeholder disappeared");
  const deliveryFailure =
    input.failure === undefined ? undefined : compactionFailureFrom(input.failure, "delivery");
  const failure =
    prepared?.kind === "failed"
      ? prepared.failure
      : prepared?.kind === "usable" && deliveryFailure?.phase === "delivery"
        ? undefined
        : deliveryFailure;
  let blocks: Block[] = [];
  if (prepared?.kind === "usable" && failure === undefined) {
    const persisted = [prepared.summaryBlock, ...prepared.reshown.blocks];
    blocks = persisted.map(localBlockFromEvent);
    if (prepared.refreshedBinding)
      await deps.agentRevisions.replaceThreadBinding(
        threadId,
        prepared.refreshedBinding.revision?.id ?? null,
        prepared.refreshedBinding.configuration,
        prepared.refreshedBinding.invokedSkills,
      );
    await beginPromptEpoch(deps, {
      threadId,
      boundaryTurnId: placeholder.id,
      bake: { compose: prepared.composition.bakeContent },
      completion: {
        blocks: persisted,
        compactionModel: prepared.model,
        metadata: { ...(settled.metadata as JsonObject), ...prepared.metadata },
        afterEvents: async () => {
          const thread = await deps.repos.threads.findById(threadId);
          if (!thread) throw new Error("Compacted thread disappeared");
          deps.afterCommit(() =>
            deps.connections?.saved(thread, prepared.composition.bakeContent.bakedConnections),
          );
          await recordReferenceEvidence(
            deps,
            { projectId: thread.projectId as ProjectId, threadId, turnId: placeholder.id },
            prepared.reshown.evidence,
          );
        },
        events: (bakeId) => [
          {
            type: "context.compacted",
            compactionTurnId: placeholder.id,
            compactedThrough: prepared.decision.plan.compactedThrough as NonNullable<
              Decision["plan"]["compactedThrough"]
            >,
            bakeId,
            model: prepared.model,
            tokensBefore: prepared.decision.tokensBefore,
            tokensAfter: prepared.tokensAfter,
          },
        ],
      },
    });
  } else {
    const outcome = failure ?? { reason: "compaction_failed" as const, phase: "delivery" as const };
    const failed = {
      ...settled,
      status: "error" as const,
      error: turnFailedCopy(settled),
      metadata: compactionFailureMetadata(settled.metadata, outcome),
      completedAt: new Date().toISOString(),
    };
    await persistAndAppendEvents(deps, threadId, async () => ({
      result: undefined,
      events: [
        {
          type: "turn.error",
          turn: failed,
          error: compactionFailureMeridianError(
            outcome,
            compactionFailureDiagnosticMessage(outcome.reason),
          ),
        },
      ],
    }));
  }
  const turn = await deps.repos.turns.findById(placeholder.id);
  if (!turn) throw new Error("Compaction placeholder disappeared");
  return { turn, blocks };
}

export async function failCompactionSuccessor(input: {
  deps: OrchestratorDeps;
  threadId: ThreadId;
  placeholder: Turn;
  boundary: DeliveryBoundary;
  optional?: boolean;
  settleResponses: () => Promise<void>;
  failure: unknown;
}) {
  const failure = compactionFailureFrom(input.failure, "delivery");
  try {
    return await input.deps.delivery.advanceBoundary({
      ...input.boundary,
      prepareCurrent: async (): Promise<PreparedCompaction> => ({ kind: "failed", failure }),
      prepareNextContext: input.optional
        ? (drain, _prepared, selection) =>
            input.boundary.prepareNextContext(drain, undefined, selection)
        : prepareCompactionContext,
      current: {
        kind: "placeholder",
        complete: (prepared, failure) => completeCompactionCurrent({ ...input, prepared, failure }),
      },
    });
  } catch (error) {
    throw new UnsettledPlaceholderError(error);
  }
}
