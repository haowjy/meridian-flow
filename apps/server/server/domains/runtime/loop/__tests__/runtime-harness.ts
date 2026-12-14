import type { UserMessageBlock } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import type { Gateway } from "@meridian-flow/runtime/gateway";
import { compactionPolicyFor } from "../../../../lib/gateway/model-catalog.js";
import {
  MODEL_REGISTRY,
  registeredModels,
  registryTokenRateSource,
} from "../../../../lib/gateway/registry.js";
import { toProviderConfig } from "../../../../lib/gateway/registry-build.js";
import { type DetachedWorkTracker, processDetachedWork } from "../../../../shared/detached-work.js";
import { createQuietDrizzleJournalWriter } from "../../../../test-support/journal-writer.js";
import { seedThreadProject } from "../../../../test-support/thread-fixtures.js";
import { createDrizzleRepositoriesForTest } from "../../../../test-support/thread-repositories.js";
import { testWorkHandle } from "../../../../test-support/work-handle.js";
import {
  BILLING_MARGIN,
  type CreditLedger,
  createBillingUsagePolicy,
  createDrizzleCreditLedger,
} from "../../../billing/index.js";
import { createDrizzleModelEvidence } from "../../../collab/adapters/drizzle-model-evidence.js";
import type { NoticePort } from "../../../notices/index.js";
import { createInMemoryEventSink } from "../../../observability/index.js";
import { createDrizzleEventJournalReader } from "../../../threads/adapters/drizzle/event-reader.js";
import {
  createThreadEventHub,
  type SequencedEventInternal,
  type ThreadRepositories,
} from "../../../threads/index.js";
import { createDrizzleGivenAddresses } from "../../adapters/drizzle-given-addresses.js";
import { createDrizzleRunClaim } from "../../adapters/drizzle-run-claim.js";
import { createWriterTurnProducer } from "../../admission/writer-turn-producer.js";
import { createAskService } from "../../asks/ask-service.js";
import { createModelCall, type ModelCallCredits } from "../../model-call.js";
import { createInMemoryModelRequestDebugStore } from "../../model-request-debug/index.js";
import type { ChildRunCoordinator } from "../../spawn/child-run-coordinator.js";
import { createToolExecutor, createToolRegistry } from "../../tools/index.js";
import type { OrchestratorDeps } from "../orchestrator.js";
import { createOrchestrator } from "../orchestrator.js";
import type { TurnCreditAdmission } from "../ports.js";
import { createRunStarter } from "../run-starter.js";
import { resolveTurnRunner } from "../runner-selection.js";
import { createWakeIfRunnable } from "../wake-if-runnable.js";
import { admitted } from "./media-test-support.js";
import { createTestAgentBinding } from "./runtime-fixtures.js";
import { scriptedSummarizer } from "./scripted-summarizer.js";
import { createTestDrizzleDelivery } from "./test-drizzle-delivery.js";
import { createInertGateway } from "./test-gateway.js";

function noopChildRunCoordinator(): ChildRunCoordinator {
  return {
    async runChild() {
      throw new Error("Test child run coordinator not configured");
    },
  };
}

export function createRuntimeHarness(
  db: Database,
  overrides: Omit<Partial<OrchestratorDeps>, "repos" | "delivery" | "gateway" | "billingUsage"> & {
    repos?: ThreadRepositories;
    gateway?: Gateway;
    billingUsage?: TurnCreditAdmission & ModelCallCredits;
    delivery?: ReturnType<typeof createTestDrizzleDelivery>;
    backgroundTasks?: DetachedWorkTracker;
    creditLedger?: CreditLedger;
    boundThreads?: () => readonly string[];
    notices?: NoticePort;
  } = {},
) {
  const {
    boundThreads,
    notices,
    creditLedger: suppliedLedger,
    delivery: suppliedDelivery,
    ...dependencies
  } = overrides;
  const backgroundTasks = overrides.backgroundTasks ?? processDetachedWork;
  const repos = overrides.repos ?? createDrizzleRepositoriesForTest(db);
  const creditLedger = suppliedLedger ?? createDrizzleCreditLedger(db);
  const gateway = overrides.gateway ?? createInertGateway();
  const billingUsage = overrides.billingUsage ?? createBillingUsagePolicy(creditLedger);
  const rateSource = registryTokenRateSource();
  const defaultFixtureModel = MODEL_REGISTRY.providers
    .flatMap((entry) =>
      toProviderConfig(entry).models.map((model) => ({ ...model, wire: entry.adapter })),
    )
    .find((model) => model.id === "gpt-5.6-luna");
  if (!defaultFixtureModel) throw new Error("Missing Luna test model");
  const flowBackedProviders = new Set([
    ...gateway.listModels().map((model) => model.provider),
    defaultFixtureModel.provider,
  ]);
  const modelCall = createModelCall({
    gateway,
    flowBackedProviders,
    providerCredentials: {
      decryptApiKey: async () => null,
      markStatusIfVersion: async () => false,
    },
    credits: billingUsage,
    rateSource,
    margin: BILLING_MARGIN,
    resolveModel(id) {
      const model =
        gateway.listModels().find((entry) => entry.id === (id ?? gateway.getDefaultModel())) ??
        defaultFixtureModel;
      const writer = rateSource.findRate(model.provider, model.id)?.writer ?? {
        input: 0,
        output: 0,
      };
      return { model, writer };
    },
  });

  const journal = createDrizzleEventJournalReader(db);
  const eventWriter = overrides.eventWriter ?? createQuietDrizzleJournalWriter(db);
  const toolRegistry = overrides.toolRegistry ?? createToolRegistry();
  const runClaim = overrides.runClaim ?? createDrizzleRunClaim(db);
  const shutdown = overrides.shutdown ?? { started: false };
  const defaultBinding = {
    projectId: "00000000-0000-0000-0000-000000000001",
    execution: {
      scope: {
        workId: "00000000-0000-0000-0000-000000000002",
        workHandle: testWorkHandle("w1"),
      },
      aiWriteMode: "direct" as const,
      draftId: "workdraft001",
    },
  };
  const workContext = overrides.workContext ?? {
    async readBinding(threadId) {
      const thread = await repos.threads.findById(threadId);
      if (!thread) return defaultBinding;
      return {
        projectId: thread.projectId,
        execution: {
          scope: {
            workId: thread.workId ?? defaultBinding.execution.scope.workId,
            workHandle: defaultBinding.execution.scope.workHandle,
          },
          aiWriteMode: thread.aiWriteMode,
          draftId: thread.draftId ?? defaultBinding.execution.draftId,
        },
      };
    },
    async renderWorkspace() {
      return "Work: test";
    },
  };
  const delivery =
    suppliedDelivery ??
    createTestDrizzleDelivery(db, {
      backgroundTasks,
      toolRegistry,
      workContext,
      repos,
      eventWriter,
      ...(notices && { notices }),
      runClaim,
    });
  let wakeIfRunnable!: (threadId: string) => Promise<void>;
  const deps: OrchestratorDeps & { creditLedger: CreditLedger } = {
    creditLedger,
    summarizer: scriptedSummarizer(),
    gateway,
    promptHintsFor: () => [],
    compactionPolicyFor,
    toolExecutor: overrides.toolExecutor ?? createToolExecutor(toolRegistry),
    documentRevisions: {
      async current({ documentIds }) {
        return new Map(documentIds.map((id) => [id, null]));
      },
    },
    referenceReader: {
      async read() {
        throw new Error("Reference reader not configured");
      },
    },
    repos,
    eventWriter,
    headSeq: journal.headSeq,
    agentRevisions: createTestAgentBinding(
      gateway.getDefaultModel?.() ?? "stub-model",
      "",
      boundThreads,
    ),
    agentCatalog: {
      resolveSkill: async () => undefined,
      refreshBinding: async () => undefined,
      followRemovedModel: async (_userId, _projectId, _thread, bound) => bound,
    },
    toolRegistry,
    modelCall,
    childRunCoordinator: noopChildRunCoordinator(),
    eventSink: createInMemoryEventSink(),
    wakeIfRunnable: (threadId) => wakeIfRunnable(threadId),
    modelRequestDebug: createInMemoryModelRequestDebugStore(),
    runClaim,
    handoffBriefs: {
      async stop() {
        return false;
      },
    },
    lineage: {
      async cancel(_threadId, decide) {
        const { result, execution } = await decide();
        return { result, execution, targets: [] };
      },
      async endSubtree() {
        return [];
      },
    },
    afterCommit: (task) => task(),
    askRequests: {
      request: (input) => createAskService({ repos, eventWriter, delivery }).request(input),
    },
    reports: {
      async publish() {},
    },
    delivery,
    mediaResolver: overrides.mediaResolver ?? {
      async resolve() {
        return null;
      },
    },
    documentEvidence: createDrizzleModelEvidence(db),
    runnerSelection: {
      modelMaker: (id) => (id ? registeredModels.get(id)?.maker : undefined),
      resolveRunner: (input) => resolveTurnRunner(input),
    },
    providerCredentials: {
      readActiveRoute: async () => ({ route: "flow" }),
    },
    ...dependencies,
    billingUsage,
    backgroundTasks,
    shutdown,
    workContext,
  };
  let runtime: ReturnType<typeof createOrchestrator>;
  const orchestrator = () => (runtime ??= createOrchestrator(deps));
  wakeIfRunnable = createWakeIfRunnable({
    delivery,
    runStarter: createRunStarter(
      { startDrain: (id) => orchestrator().startDrain(id) },
      deps.eventSink,
    ),
    shutdown,
  });
  const producer = createWriterTurnProducer({
    givenAddresses: createDrizzleGivenAddresses(db),
    async threadHasLiveWork() {
      return true;
    },
    persistence: { repos, eventWriter },
    hub: { headSeq: deps.headSeq },
    runner: { getRunningTurn: (id) => orchestrator().getRunningTurn(id) },
    turns: repos.turns,
    delivery,
    asks: createAskService({ repos, eventWriter, delivery }),
    inbox: delivery,
    records: {
      async lookup() {
        return null;
      },
      async retire(input) {
        return { kind: "retired", submissionId: input.submissionId, code: "retired" };
      },
      async insert() {},
    },
    async attachDocument() {},
  });
  return {
    deps,
    rawGateway: gateway,
    backgroundTasks,
    repos,
    creditLedger,
    eventWriter,
    inbox: delivery,
    runClaim,
    get orchestrator() {
      return orchestrator();
    },
    delivery,
    async send(
      threadId: string,
      text: string,
      options: {
        blocks?: Parameters<typeof admitted>[0];
        activatedSkillSlugs?: readonly string[];
      } = {},
    ) {
      const thread = await repos.threads.findById(threadId);
      if (!thread) throw new Error("Missing fixture thread");
      const blocks = options.blocks ?? [{ type: "text", text }];
      const result = await producer.enqueue({
        admission: {
          actorUserId: thread.userId,
          threadId,
          submissionId: crypto.randomUUID(),
          blocks,
          references: [],
          activatedSkillSlugs: options.activatedSkillSlugs,
        },
        text,
        fingerprint: "fixture-fingerprint",
        blocks: admitted(blocks),
        references: [],
      });
      if (!("userTurnId" in result)) throw new Error("Expected accepted fixture send");
      return result;
    },
    startDrain: (threadId: string) => orchestrator().startDrain(threadId),
  };
}

export async function runtimeScenario(
  db: Database,
  options: Parameters<typeof createRuntimeHarness>[1] & {
    gateway: Gateway;
    creditsMillicredits?: string;
    project?: Awaited<ReturnType<typeof seedThreadProject>>;
  },
) {
  const { creditsMillicredits = "1000000", project: suppliedProject, ...ports } = options;
  const project = suppliedProject ?? (await seedThreadProject(db));
  const { userId } = project;
  const repos = createDrizzleRepositoriesForTest(db);
  const thread = await repos.threads.create({
    aiWriteMode: "direct",
    userId,
    projectId: project.id,
  });
  const journal = createDrizzleEventJournalReader(db);
  const hub = createThreadEventHub({
    journalWriter: createQuietDrizzleJournalWriter(db),
    journalReader: journal,
    eventSink: options.eventSink ?? createInMemoryEventSink(),
  });
  let settledRuns = 0;
  const settled = new Map<number, ReturnType<typeof runtimeGate<void>>>();
  function untilSettled(count = 1) {
    if (settledRuns >= count) return Promise.resolve();
    let gate = settled.get(count);
    if (!gate) {
      gate = runtimeGate();
      settled.set(count, gate);
    }
    return gate.promise;
  }
  const harness = createRuntimeHarness(db, {
    ...ports,
    repos,
    eventWriter: hub,
    headSeq: hub.headSeq,
    boundThreads: () => [thread.id],
    onRunSettled(id) {
      options.onRunSettled?.(id);
      settled.get(++settledRuns)?.open();
    },
  });
  await harness.creditLedger.grant({
    userId,
    source: "manual",
    amountMillicredits: creditsMillicredits,
    reason: "runtime fixture",
  });
  const projectedEvents: SequencedEventInternal[] = [];
  await hub.catchupAndSubscribe(thread.id, 0n, (entry) => projectedEvents.push(entry));
  return {
    ...harness,
    repos,
    userId,
    project,
    thread,
    journal,
    projectedEvents,
    untilSettled,
  };
}
function runtimeGate<T = void>() {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}
