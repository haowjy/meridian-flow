import { isMeridianError } from "@meridian/contracts/errors";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { ModelInfo } from "@meridian-flow/runtime/gateway";
import type { DetachedWorkTracker } from "../../../shared/detached-work.js";
import type { DocumentRevisions } from "../../context/index.js";
import type { EventSink } from "../../observability/index.js";
import type { AgentRevisionStore, BoundAgentCatalog } from "../../packages/index.js";
import type { ProviderCredentialsService } from "../../providers/index.js";
import type {
  BlockRepository,
  LiveEventWriter,
  ModelResponseRepository,
  ThreadRepositories,
  ThreadRepository,
  TurnRepository,
} from "../../threads/index.js";
import { ThreadConversationContextError } from "../../threads/index.js";
import type { AskService } from "../asks/ask-service.js";
import type { ModelCall, ModelDiscovery } from "../model-call.js";
import type { ModelRequestDebugStore } from "../model-request-debug/index.js";
import type { ConnectionsPort } from "../ports/connections.js";
import type { ConversationSummarizer } from "../ports/conversation-summarizer.js";
import type { DocumentEvidence } from "../ports/document-evidence.js";
import type { HandoffBriefStopper } from "../ports/handoff-briefs.js";
import { MediaResolutionError, type MediaResolverPort } from "../ports/media-resolver.js";
import type { ChildRunCoordinator } from "../spawn/child-run-coordinator.js";
import type { ToolExecutor, ToolRegistry } from "../tools/index.js";
import { CompactionPreparationError } from "./compaction/decision.js";
import type { CompactionPolicy } from "./compaction/index.js";
import type { RunLoopDelivery, RunSessionDelivery } from "./delivery/runtime-delivery.js";
import type { HostedHarness } from "./hosted-harness.js";
import type { MediaModel } from "./media-context.js";
import type { RunClaim, TurnCreditAdmission } from "./ports.js";
import type { PromptHintName } from "./prompt-hint-catalog.js";
import type { ReferenceReader } from "./reference-context.js";
import { errorTerminal, RequestPreparationError } from "./run-failure.js";
import {
  createRunSessions,
  type LineageCancellation,
  type RunSessionReports,
} from "./run-session.js";
import { prepareLoop } from "./run-start.js";
import type { ModelMaker } from "./runner-selection.js";
import type { WorkContextReader } from "./work-context.js";

export interface OrchestratorRepositories {
  asks: ThreadRepositories["asks"];
  threads: ThreadRepository;
  turns: TurnRepository;
  promptBakes: ThreadRepositories["promptBakes"];
  mediaInclusions: ThreadRepositories["mediaInclusions"];
  blocks: BlockRepository;
  modelResponses: ModelResponseRepository;
  executionReports: ThreadRepositories["executionReports"];
  readSnapshot: ThreadRepositories["readSnapshot"];
  transaction<T>(operation: () => Promise<T>): Promise<T>;
  runTurnStartTransition<T>(
    threadId: ThreadId,
    expectedActiveLeafTurnId: TurnId | null,
    operation: () => Promise<T>,
  ): Promise<T>;
}

export interface OrchestratorDeps {
  backgroundTasks: DetachedWorkTracker;
  shutdown: { started: boolean };
  summarizer: ConversationSummarizer;
  gateway: ModelDiscovery;
  modelCall: ModelCall;
  toolExecutor: ToolExecutor;
  referenceReader: ReferenceReader;
  documentRevisions: DocumentRevisions;
  repos: OrchestratorRepositories;
  eventWriter: LiveEventWriter;
  headSeq(threadId: ThreadId): Promise<bigint>;
  onRunStarted?: (threadId: ThreadId) => void;
  onRunSettled?: (threadId: ThreadId) => void;
  agentPresence?: {
    requested(threadId: ThreadId, request: { agentName: string | null }): void;
  };
  lineage: LineageCancellation;
  askRequests: Pick<AskService, "request">;
  afterCommit(task: () => void): void;
  reports: RunSessionReports;
  agentRevisions: Pick<
    AgentRevisionStore,
    | "readThreadBinding"
    | "readSource"
    | "readRevision"
    | "recordInvokedSkill"
    | "replaceThreadBinding"
  >;
  agentCatalog: Pick<BoundAgentCatalog, "resolveSkill" | "refreshBinding" | "followRemovedModel">;
  toolRegistry: ToolRegistry;
  workContext: WorkContextReader;
  connections?: ConnectionsPort;
  billingUsage: TurnCreditAdmission;
  childRunCoordinator: ChildRunCoordinator;
  eventSink: EventSink;
  wakeIfRunnable(threadId: ThreadId): Promise<void>;
  modelRequestDebug: ModelRequestDebugStore;
  delivery: RunLoopDelivery & RunSessionDelivery;
  handoffBriefs: HandoffBriefStopper;
  runClaim: RunClaim;
  mediaResolver: MediaResolverPort;
  resolveOpenRouterMediaModel?: (
    model: ModelInfo | null,
    modelId: string | undefined,
  ) => Promise<MediaModel | null>;
  mediaLinkWindowSeconds?: number;
  promptHintsFor(modelId: string | undefined): readonly PromptHintName[];
  compactionPolicyFor(modelId: string | undefined): CompactionPolicy;
  documentEvidence: DocumentEvidence;
  modelMaker: ModelMaker;
  providerCredentials: Pick<ProviderCredentialsService, "readActiveRoute">;
  hostedHarness?: HostedHarness;
}

export function createOrchestrator(deps: OrchestratorDeps) {
  return createRunSessions({
    ...deps,
    setup: (input) => prepareLoop(deps, input),
    async finalizeFailure(input) {
      const error =
        input.error instanceof RequestPreparationError ? input.error.original : input.error;
      const contextError = error instanceof ThreadConversationContextError ? error : null;
      const mediaResolutionError = error instanceof MediaResolutionError ? error : null;
      const requestPreparationFailed = input.error instanceof RequestPreparationError;
      const shutdownAbort = input.signal?.reason === "shutdown";
      const failedTurn = await deps.repos.turns.findById(input.turnId);
      if (!failedTurn) throw new Error(`Failure turn not found: ${input.turnId}`);
      const outcome = await deps.delivery.close({
        lease: input.lease,
        turnId: input.turnId,
        cause: input.signal?.aborted
          ? shutdownAbort
            ? {
                kind: "failed",
                reason: "shutdown",
                error: "Runtime shut down before the response completed",
              }
            : { kind: "cancelled", reason: "cancelled" }
          : isMeridianError(error)
            ? errorTerminal(error)
            : {
                kind: "failed",
                reason:
                  (error instanceof CompactionPreparationError
                    ? error.reason
                    : contextError?.code) ??
                  (mediaResolutionError
                    ? "media_resolution_failed"
                    : requestPreparationFailed
                      ? "request_preparation_failed"
                      : "execution_error"),
                error: error instanceof Error ? error.message : String(error),
              },
      });
      if (outcome.kind !== "completed") throw new Error("Failure finalization cannot split");
      return outcome.completion.turn;
    },
  });
}
