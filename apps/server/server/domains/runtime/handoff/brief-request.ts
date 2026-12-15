import type { Thread, Turn } from "@meridian/contracts/threads";
import type { GenerateRequest } from "@meridian-flow/runtime/gateway";
import { emitEvent, unknownToEventPayload } from "../../observability/index.js";
import {
  type HandoffFailureOutcome,
  HandoffSeedMetadataCodec,
  loadLocalActivePath,
  loadThreadConversationContext,
} from "../../threads/index.js";
import { changedDocumentUris } from "../loop/compaction/compaction-revisions.js";
import { projectActiveHistory } from "../loop/compaction/index.js";
import type { OrchestratorDeps } from "../loop/lifecycle/orchestrator.js";
import { resolveHandoffPayerFunding } from "../loop/lifecycle/runner-selection.js";
import { prepareRequestContext } from "../loop/prompt/request-preparation.js";
import { threadModelId } from "../loop/prompt/turn-context-assembly.js";
import type { SummaryOutcome } from "../ports/conversation-summarizer.js";
import { previousAttemptRejectedAsTooLarge } from "../summary/summary-path.js";

export type HandoffBriefOutcome =
  | SummaryOutcome
  | { kind: "failed"; error: unknown; modelResponses: SummaryOutcome["modelResponses"] }
  | { kind: "cancelled"; modelResponses: SummaryOutcome["modelResponses"] };

export type HandoffBriefFunding = "writer_credits" | "flow_sponsored";

export async function resolveHandoffBriefFunding(
  deps: OrchestratorDeps,
  destination: Thread,
  seed: Turn,
): Promise<HandoffBriefFunding> {
  const metadata = HandoffSeedMetadataCodec.safeParse(seed.metadata);
  const source = metadata.success
    ? await deps.repos.threads.findByIdIncludingDeleted(metadata.data.sourceThreadId)
    : null;
  const [sourceModelId, destModelId] = await Promise.all([
    source
      ? threadModelId({
          thread: source,
          agentRevisions: deps.agentRevisions,
          agentCatalog: deps.agentCatalog,
          gateway: deps.gateway,
        })
      : Promise.resolve(undefined),
    threadModelId({
      thread: destination,
      agentRevisions: deps.agentRevisions,
      agentCatalog: deps.agentCatalog,
      gateway: deps.gateway,
    }),
  ]);
  return resolveHandoffPayerFunding(deps, {
    userId: destination.userId,
    modelIds: [sourceModelId, destModelId],
  });
}

export async function generateHandoffBrief(
  deps: OrchestratorDeps,
  destination: Thread,
  seed: Turn,
  signal: AbortSignal,
  funding: HandoffBriefFunding,
): Promise<{ outcome: HandoffBriefOutcome; failure?: HandoffFailureOutcome }> {
  const metadata = HandoffSeedMetadataCodec.parse(seed.metadata);
  const source = await deps.repos.threads.findByIdIncludingDeleted(metadata.sourceThreadId);
  if (!source) throw new Error("Handoff source is missing");
  const context = await loadThreadConversationContext(deps.repos, source, metadata.cutoffTurnId);
  const projection = projectActiveHistory(context.turns, context.blocks, source);
  let requestInHand: GenerateRequest;
  try {
    const prepared = await prepareRequestContext({
      deps,
      thread: source,
      threadId: source.id,
      referenceTurnId: metadata.cutoffTurnId,
      currentTurnId: seed.id,
      ...context,
      payer: null,
      readReferences: false,
      skipCompaction: true,
      signal,
    });
    requestInHand = prepared.assembled.generateRequest;
  } catch (error) {
    signal.throwIfAborted();
    emitEvent(deps.eventSink, {
      level: "warn",
      source: "runtime.handoff",
      name: "source_prepare.failed",
      correlation: { threadId: destination.id, turnId: seed.id },
      payload: unknownToEventPayload(error),
    });
    return {
      outcome: {
        kind: "failed",
        error,
        modelResponses: [],
      },
      failure: { reason: "handoff_brief_failed", phase: "source_prepare" },
    };
  }
  const changedDocuments = await changedDocumentUris({
    threadId: source.id,
    projection,
    policies: (name) => deps.toolRegistry.getRegistration(name)?.documentText,
    revisions: deps.documentRevisions,
  });
  const outcome = await deps.summarizer.summarize({
    owner: {
      userId: destination.userId,
      rootThreadId: destination.rootThreadId,
      threadId: destination.id,
      turnId: seed.id,
    },
    source: { threadId: source.id, throughTurnId: metadata.cutoffTurnId },
    instruction: "handoff",
    incomingAgentName: destination.agentName ?? "the selected Agent",
    changedDocuments,
    requestInHand,
    funding,
    knownTooLarge: previousAttemptRejectedAsTooLarge(
      await loadLocalActivePath(deps.repos.turns, seed.id),
      seed.id,
      "handoff_seed",
    ),
    projection,
    signal,
  });
  if (outcome.kind === "complete" || outcome.kind === "cancelled") return { outcome };
  return {
    outcome,
    failure: {
      reason: outcome.rejectionReason ?? "handoff_brief_failed",
      phase: "summary",
    },
  };
}
