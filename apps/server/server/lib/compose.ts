import { numberedView } from "@meridian/agent-edit";
import type { UserId } from "@meridian/contracts";
import type {
  AgentPackageUpdate,
  AgentsLevel,
  ImportPackageRequest,
  ImportPackageResponse,
  InspectImportRequest,
  InspectImportResponse,
  UpdateImportRequest,
  UpdateImportResponse,
} from "@meridian/contracts/agents";
import { resolveDevAuthUser } from "@meridian/contracts/dev-auth";
import { meridianErrorFromSystem } from "@meridian/contracts/errors";
import type { Project } from "@meridian/contracts/projects";
import type { ProjectId, ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { ThreadKind } from "@meridian/contracts/threads";
import type { Database } from "@meridian/database";
import type { ModelInfo } from "@meridian-flow/runtime/gateway";
import type { MockScriptQueue } from "@meridian-flow/runtime/gateway/mock";
import { createQuickJsRunner } from "@meridian-flow/runtime/script/quickjs";
import { createStripeCustomerProvisioner } from "../domains/billing/adapters/drizzle/stripe-customer-provisioner.js";
import { createStripeBillingGateway } from "../domains/billing/adapters/stripe/stripe-gateway.js";
import {
  BILLING_MARGIN,
  type BillingService,
  createBillingDomain,
  createDrizzleByoUsageReader,
  createDrizzleCreditLedger,
} from "../domains/billing/index.js";
import { createDrizzleWorkDraftPendingStore } from "../domains/collab/adapters/drizzle-work-draft-pending.js";
import {
  type CollabDomain,
  createCollabDomain,
  createLinkScopeObserver,
  type DocumentLinkScopes,
} from "../domains/collab/index.js";
import { type Comments, createComments } from "../domains/comments/index.js";
import { createDrizzleContextImportReveal } from "../domains/context/adapters/drizzle-import-reveal.js";
import {
  type ChatUploads,
  createAgentLevelFiles,
  createContextUploadContentPort,
  createDocumentAddressResolver,
  createDocumentLinkResolver,
  createDocumentReadHints,
  createDocumentRevisions,
  createDrizzleChatUploads,
  createDrizzleChatUploadsOwners,
  createDrizzleDocumentLinkHistory,
  createDrizzleDocumentLinkScopes,
  createDrizzleFigureDocumentRepository,
  createDrizzleLineageScratchLifecycle,
  createDrizzleLinkAheadRegistry,
  createDrizzleProjectContextAvailability,
  createDrizzleScratchLineages,
  createDrizzleUploadIdentityPort,
  createDrizzleUploadIntakeRepository,
  createExtractToSpace,
  createFigureAssetService,
  createNoteLinks,
  createProductionUnifiedContextPortFactory,
  createProjectHints,
  createProjectWakeHub,
  createSpaceInstructionsReader,
  createSpaceMounts,
  createUploadIntake,
  type DocumentLinkResolver,
  type FigureAssetService,
  type NoteLinks,
  type ProjectContextAvailabilityPort,
  type ProjectWakeHub,
  type UnifiedContextPortFactory,
  type UploadIdentityPort,
  type UploadIntake,
} from "../domains/context/index.js";
import { createDrizzleExportSnapshotStore } from "../domains/export/adapters/drizzle-export-snapshot.js";
import {
  createProjectExport,
  type ProjectExport,
} from "../domains/export/domain/project-export.js";
import type { ExportDocumentReader } from "../domains/export/ports/export-documents.js";
import {
  createDrizzleFileFacts,
  createFileAccess,
  createPgFileAccessChanges,
  createSpaceMemberGrants,
  type FileAccess,
  type FileAccessChanges,
  type PgFileAccessChanges,
} from "../domains/file-policy/index.js";
import {
  createAgentUploadStaging,
  createProductionImportOrganizer,
  createProductionImportService,
  type ImportOrganizer,
  type ImportService,
  listOpenImports,
} from "../domains/import/index.js";
import {
  type ConnectedAppStore,
  createDrizzleCallStore,
  createDrizzleConnectedAppStore,
  createDrizzleConnectionStore,
  createDrizzleEventSubscriptionStore,
  createMcpConnections,
  createTokenCipher,
  type McpConnections,
} from "../domains/mcp/index.js";
import { createDrizzleNoticePort, type NoticePort } from "../domains/notices/index.js";
import {
  type EventQuery,
  type EventSink,
  emitEvent,
  unknownToEventPayload,
} from "../domains/observability/index.js";
import curatedMarketplaceEntries from "../domains/packages/curated.json" with { type: "json" };
import {
  type AgentRevisionStore,
  type BoundAgentCatalog,
  type CuratedPackageEntry,
  checkPackageUpdates,
  createAgentCommandHistory,
  createAgentCommands,
  createBoundAgentCatalog,
  createDrizzleAgentRevisionStore,
  createDrizzleMarketplaceStore,
  createDrizzlePackageStore,
  createGithubPackageFetcher,
  createMarketplacePublisher,
  createPackageLevels,
  createPackageSourceRouter,
  createPackageWorkspace,
  createStoredPackageFetcher,
  createWritingPackInstaller,
  type MarketplacePublisher,
  type PackageAction,
  type PackageStoreEvent,
  type PackageUpload,
  type PackageWorkspace,
  readUploadedPackage,
  reconcilePackageTrash,
  type SyncCuratedResult,
  syncCuratedPackages,
} from "../domains/packages/index.js";
import {
  type AccountSettingsRepository,
  createDrizzleAccountSettingsRepository,
} from "../domains/preferences/index.js";
import {
  type CompleteOnboardingInput,
  type CompleteOnboardingResult,
  type CreateProjectWithTemplateInput,
  completeOnboarding,
  createDrizzleProjectRepository,
  createDrizzleProjectWorkAuthorityResolver,
  createDrizzleProjectWorkRepository,
  createDrizzleSpaceSharing,
  createDrizzleSpaceSlugs,
  createDrizzleUserRepository,
  createDrizzleWorkPurger,
  createProject,
  createWorkProjectionMutation,
  ensurePersonalSpace,
  type ProjectRepository,
  type ProjectWorkAuthorityResolver,
  type WorkRepository as ProjectWorkRepository,
  type SpaceSlugs,
  type UserRepository,
} from "../domains/projects/index.js";
import {
  createDrizzleProviderCredentialsStore,
  createProviderCredentialsService,
  type ProviderCredentialsService,
} from "../domains/providers/index.js";
import {
  createDrizzleRecentDocumentsRepository,
  type RecentDocumentsRepository,
} from "../domains/recent-documents/index.js";
import { type AskService, createAskService } from "../domains/runtime/asks/ask-service.js";
import {
  activatedSkillAuthorizer,
  asMultiThreadLocker,
  type CommandResolver,
  type ConnectionsPort,
  cacheColdAt,
  cacheTtlSeconds,
  createChildRunCoordinator,
  createChildRunDriver,
  createCommandRecovery,
  createConversationSummarizer,
  createDrizzleAdmissionRecords,
  createDrizzleGivenAddresses,
  createDrizzleRunClaim,
  createDrizzleRuntimeDelivery,
  createHandoffSeedRenderer,
  createInboxWaker,
  createInspectionToolRegistrations,
  createLineageCancellation,
  createMcpToolRegistrations,
  createModelCall,
  createOrchestrator,
  createOrphanReportRepair,
  createPreExpiryWakeScheduler,
  createPrefixCacheStateService,
  createReportPublisher,
  createSandboxTaskManager,
  createSandboxToolResultUpdater,
  createSpawnToolRegistrations,
  createSubagentActivityRefresher,
  createToolExecutor,
  createToolRegistry,
  createUserTurnAdmission,
  createWebToolRegistrations,
  createWorkContextReader,
  createWriterTurnProducer,
  findModelTokenRate,
  keepOpenInstructions,
  type ModelDiscovery,
  type ModelMaker,
  type PreExpiryWakeScheduler,
  previewThreadSwap,
  type RunClaim,
  type RunTurnPort,
  readAgentChain,
  readChainPermission,
  readRunStateAtHead,
  type SandboxTaskManager,
  sweepWakes,
  type ThreadControls,
  type ToolExecutor,
  type ToolRegistry,
  type TurnRunner,
  threadHasLiveWork,
  type UserTurnAdmission,
  type WorkContextReader,
} from "../domains/runtime/index.js";
import { wakeOnContendedRelease } from "../domains/runtime/loop/lifecycle/contended-claim-wake.js";
import { createWakeIfRunnable } from "../domains/runtime/loop/lifecycle/wake-if-runnable.js";
import { modelInfo, threadModelId } from "../domains/runtime/loop/prompt/turn-context-assembly.js";
import type { ModelRequestDebugStore } from "../domains/runtime/model-request-debug/index.js";
import { createModelRequestDebugStore } from "../domains/runtime/model-request-debug/index.js";
import {
  createObjectRelease,
  type LocalObjectStoreAdapter,
  type ObjectStorePort,
} from "../domains/storage/index.js";
import {
  createNoopTelemetrySink,
  createPostHogTelemetrySink,
  type TelemetrySink,
} from "../domains/telemetry/index.js";
import { createDrizzleEventJournalReader } from "../domains/threads/adapters/drizzle/event-reader.js";
import { createDrizzleEventJournalWriter } from "../domains/threads/adapters/drizzle/event-writer.js";
import {
  createDrizzleChatHintPublisher,
  createDrizzleChatStateReader,
  createDrizzleRepositories,
} from "../domains/threads/adapters/drizzle/index.js";
import { readThreadActivity } from "../domains/threads/domain/thread-activity.js";
import {
  createDrizzleTopPrimaryChatResolver,
  type HandoffSeedRenderer,
  requireThreadOwner,
} from "../domains/threads/index.js";
import type {
  EventJournalReader,
  EventJournalWriter,
  InternalThreadRepositories,
  ThreadRepositories,
} from "../domains/threads/ports/index.js";
import {
  createThreadRuntimeService,
  type ThreadRuntimeService,
} from "../domains/threads/runtime-service.js";
import { createThreadEventHub, type ThreadEventHub } from "../domains/threads/thread-event-hub.js";
import {
  createDrizzleTreeListStore,
  type PgTreeListStore,
} from "../domains/tree/adapters/drizzle-tree-list-store.js";
import { createTrashRemovals } from "../domains/tree/adapters/trash-removals.js";
import {
  contextSpaceMounts,
  createDrizzleDocumentAddressStore,
  createDrizzleDocumentOriginals,
  createDrizzleDocumentTrash,
  createTreeReader,
  type DocumentAddressResolver,
  type DocumentOriginalsRepository,
  type DocumentTrash,
  type LinkAheadRegistry,
  loadChatUploadRows,
  type TreeListStore,
  type TreeReader,
} from "../domains/tree/index.js";
import {
  readDraftLabel,
  resolveDraftReference,
  resolveOrCreateWorkDraft,
  workDraftSummaries,
} from "../shared/chat-drafts.js";
import { type CommandStore, createCommandStore } from "../shared/commands/drizzle-commands.js";
import { processDetachedWork } from "../shared/detached-work.js";
import {
  runAfterDrizzleCommit,
  runInDrizzleSavepoint,
  runInDrizzleTransaction,
} from "../shared/drizzle-transaction.js";
import { confirmScopedEdits } from "../shared/edit-confirmation.js";
import { createSecretCipher, deriveSubkey } from "../shared/secret-cipher.js";
import { addressesInReply } from "../shared/web-address.js";
import { createAgentPresence } from "./agent-presence.js";
import {
  provisionAuthenticatedUser,
  type ResolvedExternalUser,
  resolveWorkOsUserById,
} from "./auth.js";
import { resolveDebugPathsEnabled, resolveObsVerbose } from "./env.js";
import { createGatewayFromEnv } from "./gateway/create-from-env.js";
import { createInstrumentedGateway } from "./gateway/instrumented-gateway.js";
import { compactionPolicyFor as catalogCompactionPolicyFor } from "./gateway/model-catalog.js";
import {
  agentModelUnavailableReasons,
  createWriterModelAvailability,
  MODEL_REGISTRY,
  modelFor,
  offeredModelRows,
  registeredModels,
  promptHintsFor as registryPromptHintsFor,
  registryTokenRateSource,
  type WriterModelAvailability,
} from "./gateway/registry.js";
import { createHostedClaudeFromEnv } from "./hosted-claude/create-from-env.js";
import { createPresenceRelay } from "./loro-presence.js";
import { createTreeRooms } from "./loro-tree-rooms.js";
import { createLoroGateway, type LoroGateway } from "./loro-ws-handler.js";
import {
  addressRefusal,
  createProcessMcpClient,
  parseSessionKey,
  sessionKey,
} from "./mcp-client.js";
import {
  type ConnectedAppEvents,
  createConnectedAppEvents,
} from "./mcp-server/events/connected-app-events.js";
import {
  createFlowMcpServer,
  type FlowMcpServer,
  resolveFlowMcpOAuthConfig,
} from "./mcp-server/flow-mcp-server.js";
import { createFlowMcpTokens } from "./mcp-server/token.js";
import { createModelToolRegistrations, createReferenceReader } from "./model-tools/index.js";
import { createWorkerBashRunner } from "./model-tools/mini-bash-runner.js";
import { createObjectStoreFromEnv } from "./object-store-factory.js";
import { settleCleanups } from "./process-shutdown.js";
import { createChatMedia } from "./runtime-host/chat-media.js";
import { createConnections } from "./runtime-host/connections.js";
import { createContextMediaResolver } from "./runtime-host/media-resolver.js";
import { createSandboxFromEnv } from "./sandbox/create-from-env.js";
import { resolveSecretsSealingKey } from "./secrets-sealing-key.js";
import { APP_DRAIN_DEADLINE_MS } from "./shutdown-deadlines.js";
import { createWebContent } from "./web/content.js";
import { createWebFromEnv } from "./web/create-from-env.js";
import { resolveWorkMembership } from "./work-attachment.js";

type ImportWrite<T> = <R extends T | undefined>(operation: () => Promise<R>) => Promise<R>;

export type AppServices = {
  projectExport: ProjectExport;
  comments: Comments;
  noteLinks: NoteLinks;
  imports(projectId: string, userId: string): ImportService;
  openImports(userId: string): Promise<import("@meridian/contracts").ImportSummary[]>;
  importOrganizer: ImportOrganizer;
  laneWake: LaneWakeHub;
  liveDocuments: Pick<TreeReader, "findById">;
  gateway: ModelDiscovery;
  promptHintsFor: typeof registryPromptHintsFor;
  compactionPolicyFor: typeof catalogCompactionPolicyFor;
  threadRepos: ThreadRepositories;
  journalReader: EventJournalReader;
  journalWriter: EventJournalWriter;
  threadEventHub: ThreadEventHub;
  threadRuntime: ThreadRuntimeService;
  documentSync: CollabDomain;
  loroGateway: Pick<LoroGateway, "connect" | "message" | "close">;
  commands: CommandStore;
  treeLists: TreeListStore;
  spaceMounts: ReturnType<typeof createSpaceMounts>;
  extractToSpace: ReturnType<typeof createExtractToSpace>;
  contextPorts: UnifiedContextPortFactory;
  documentOriginals: DocumentOriginalsRepository;
  documentTrash: DocumentTrash;
  projectContextAvailability: ProjectContextAvailabilityPort;
  documentAddresses: DocumentAddressResolver;
  projectWakeHub: ProjectWakeHub;
  documentLinks: DocumentLinkResolver;
  linkScopes: DocumentLinkScopes;
  projectRepo: ProjectRepository;
  spaceSlugs: SpaceSlugs;
  createProject(input: CreateProjectWithTemplateInput): Promise<Project>;
  completeOnboarding(
    input: CompleteOnboardingInput,
  ): Promise<CompleteOnboardingResult & { slug: string | null }>;
  ensurePersonalSpace(userId: UserId): Promise<{ id: ProjectId; name: string }>;
  spaceSharing: ReturnType<typeof createDrizzleSpaceSharing>;
  users: UserRepository;
  provisionUser(user: ResolvedExternalUser): Promise<UserId>;
  workRepo: ProjectWorkRepository;
  workAuthorityResolver: ProjectWorkAuthorityResolver;
  workContext: WorkContextReader;
  billing: BillingService;
  agentRevisions: AgentRevisionStore;
  agentCatalog: BoundAgentCatalog;
  packageWorkspace: PackageWorkspace;
  agentCommands: ReturnType<typeof createAgentCommands>;
  agentUploadStaging: ReturnType<typeof createAgentUploadStaging>;
  agentCommandHistory: ReturnType<typeof createAgentCommandHistory>;
  previewThreadSwap: (
    thread: Parameters<typeof previewThreadSwap>[1],
    candidate: Parameters<typeof previewThreadSwap>[2],
    actorId: string,
  ) => ReturnType<typeof previewThreadSwap>;
  agentImports: {
    checkUpdates(userId: string, projectId: string): Promise<AgentPackageUpdate[]>;
    inspect(
      userId: string,
      request: InspectImportRequest,
      upload: PackageUpload | undefined,
      canEditSpace: boolean,
    ): Promise<InspectImportResponse>;
    import(
      userId: string,
      request: ImportPackageRequest,
      upload: PackageUpload | undefined,
      runWrite: ImportWrite<PackageAction<ImportPackageResponse>>,
    ): Promise<PackageAction<ImportPackageResponse>>;
    update(
      userId: string,
      request: UpdateImportRequest,
      runWrite: ImportWrite<PackageAction<UpdateImportResponse>>,
    ): Promise<PackageAction<UpdateImportResponse>>;
  };
  marketplace: {
    adminToken: string | undefined;
    syncFromGithub: MarketplacePublisher["syncFromGithub"];
    syncCurated(stop: AbortSignal): Promise<SyncCuratedResult>;
  };
  eventSink: EventSink;
  eventQuery?: EventQuery;
  telemetrySink: TelemetrySink;
  rawTelemetrySink: TelemetrySink;
  accountSettings: AccountSettingsRepository;
  providerCredentials: ProviderCredentialsService;
  modelAvailability: WriterModelAvailability;
  mcpConnections: McpConnections;
  connectedApps: ConnectedAppStore;
  connections: ConnectionsPort;
  recentDocuments: RecentDocumentsRepository;
  orchestrator: RunTurnPort;
  runner: TurnRunner;
  /** Ends deleted threads' runs and subagent subtrees; `threadIds` must be parents first (`parentsFirst`). */
  stopThreads(threadIds: readonly ThreadId[]): Promise<void>;
  delivery: ThreadControls &
    Pick<ReturnType<typeof createDrizzleRuntimeDelivery>, "switchBranch" | "withThreadLock">;
  asks: AskService;
  handoffSeedRenderer: HandoffSeedRenderer;
  shutdown(): Promise<void>;
  recovery: {
    scanWakes(): Promise<number>;
    repairOrphans(): Promise<number>;
    ringConnectedApps(): Promise<number>;
    publishReports(): Promise<number>;
    purgeWorks(): Promise<number>;
    purgeDocuments(): Promise<number>;
    purgeDiscards(): Promise<number>;
  };
  userTurnAdmission: UserTurnAdmission;
  runClaim: Pick<RunClaim, "withExclusiveThread">;
  toolRegistry: ToolRegistry;
  toolExecutor: ToolExecutor;
  flowMcp: FlowMcpServer;
  modelRequestDebug: ModelRequestDebugStore;
  mockModelScript: MockScriptQueue | null;
  debugPaths: boolean;
  objectStore: ObjectStorePort;
  localObjectStore: LocalObjectStoreAdapter | null;
  uploadIntake: UploadIntake;
  uploadIdentity: UploadIdentityPort;
  chatUploads: ChatUploads;
  figureAssets: FigureAssetService;
  fileAccess: FileAccess;
  fileAccessChanges: FileAccessChanges;
  notices: NoticePort;
  sandboxTaskManager?: SandboxTaskManager;
};

function stripeReady(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET);
}

export type RecoveryLaneName = "import-organize" | "work-notices" | "document-derivations";

export type LaneWakeHub = {
  bind(wake: (lane: RecoveryLaneName) => void): void;
  wake(lane: RecoveryLaneName): void;
};

function createLaneWakeHub(): LaneWakeHub {
  let listener: ((lane: RecoveryLaneName) => void) | undefined;
  return {
    bind(wake) {
      listener = wake;
    },
    wake(lane) {
      listener?.(lane);
    },
  };
}

function createPreferenceGatedTelemetrySink(
  rawSink: TelemetrySink,
  accountSettings: Pick<AccountSettingsRepository, "read">,
): TelemetrySink {
  return {
    capture(input) {
      void accountSettings.read(input.distinctId as UserId).then(
        (settings) => {
          if (settings.telemetryEnabled !== false) rawSink.capture(input);
        },
        () => {
          // Best-effort: never throw or block callers on preference lookup errors.
        },
      );
    },
    shutdown: () => rawSink.shutdown(),
  };
}

const WAKE_SWEEP_LIMIT = 100;

export async function createProductionApp(input: {
  db: Database;
  eventSink: EventSink;
  eventQuery?: EventQuery;
  environment?: NodeJS.ProcessEnv;
}): Promise<{
  app: AppServices;
  listenForFileAccessChanges: PgFileAccessChanges["listen"];
  listenForConnectedAppInbox: ConnectedAppEvents["listen"];
  listenForTreeChanges: PgTreeListStore["listen"];
  fixtures: {
    rawRunClaim: Pick<RunClaim, "startExecution" | "release">;
    linkAheadRegistry: LinkAheadRegistry;
    createSubagent: InternalThreadRepositories["threads"]["createSubagent"];
  };
}> {
  const environment = input.environment ?? process.env;
  const eventSink = input.eventSink;
  const isProductionEnv =
    environment.NODE_ENV === "production" || environment.APP_ENV === "production";
  const debugPaths = resolveDebugPathsEnabled({
    rawNodeEnv: environment.NODE_ENV,
    rawAppEnv: environment.APP_ENV,
    debugFlag: environment.APP_DEBUG,
  });
  const {
    gateway: rawGateway,
    openrouterGateway: rawOpenrouterGateway,
    resolveDispatchModel,
    defaultModel,
    flowBackedProviders,
    mockScript,
  } = await createGatewayFromEnv(environment, {
    onInfo: (info) => {
      emitEvent(eventSink, {
        level: "info",
        source: "gateway",
        name: "gateway.resolved",
        payload: {
          message: info.message,
          provider: info.provider,
          model: info.model ?? null,
        },
      });
    },
    onWarning: (span) => {
      emitEvent(eventSink, {
        level: "warn",
        source: "gateway",
        name: span.name,
        payload: span.attributes ?? {},
      });
    },
  });
  const liveTestModel = environment.LIVE_TEST_MODEL || undefined;
  const promptHintsFor: AppServices["promptHintsFor"] = (id) =>
    registryPromptHintsFor(liveTestModel ?? id);
  const compactionPolicyFor: AppServices["compactionPolicyFor"] = (id) =>
    catalogCompactionPolicyFor(liveTestModel ?? id);
  const gatewayObs = {
    sink: eventSink,
    verbose: resolveObsVerbose({
      rawNodeEnv: environment.NODE_ENV,
      obsVerbose: environment.OBS_VERBOSE,
    }),
  };
  const gateway = createInstrumentedGateway(rawGateway, gatewayObs);
  const openrouterGateway = createInstrumentedGateway(rawOpenrouterGateway, gatewayObs);
  const web = createWebFromEnv(environment, eventSink);
  const db = input.db;
  const givenAddresses = createDrizzleGivenAddresses(db);
  const backgroundTasks = processDetachedWork;
  const laneWake = createLaneWakeHub();
  const projectWakeHub = createProjectWakeHub();
  const projectContextAvailability = createDrizzleProjectContextAvailability(db, eventSink);
  const projectHints = createProjectHints(projectWakeHub);
  const workProjectionMutation = createWorkProjectionMutation({
    db,
    draftOwnerHints: projectHints,
    pendingCounts: createDrizzleWorkDraftPendingStore(db),
  });
  const rawRunClaim = createDrizzleRunClaim(db, {
    holderId: `${process.pid}-${crypto.randomUUID()}`,
  });
  const linkAheadRegistry = createDrizzleLinkAheadRegistry(db, { eventSink });
  const fileAccessChanges = createPgFileAccessChanges({ db, eventSink });
  const agentRevisions = createDrizzleAgentRevisionStore(db);
  const treeLists = createDrizzleTreeListStore({
    db,
    arrivals: linkAheadRegistry,
    onPackageTrash: async (list, writer, records, before, options) => {
      if (list.kind !== "project" && list.kind !== "account") return;
      const level = list.kind === "project" ? "project" : "user";
      const trash = await reconcilePackageTrash(
        writer,
        level,
        records,
        before,
        (id) => documentSync.readWrittenText(id),
        options,
      );
      if (!trash || !(await agentRevisions.publishTrash(list, trash))) return;
      if (list.kind === "project") agentFilesHint(undefined, list.projectId, level);
      else agentFilesHint(list.userId as UserId, undefined, level);
    },
    commentReader: {
      readRoom: (room, read) => documentSync.readMarkdownRoom(room, read),
      summaries: (input) => documentSync.readChapterLinkSummaries(input),
    },
    recountAtCommit: (project, set) => workProjectionMutation.recountAtCommit(project, set),
    liveChangedUnder: (draftIds) => workProjectionMutation.liveChangedUnder(draftIds),
    onDocumentLocationsChanged: (documentIds) => {
      for (const id of documentIds) documentSync.documentDerivations.schedule(id);
    },
    fileAccessChanges,
  });
  const lineageScratch = createDrizzleLineageScratchLifecycle(db, linkAheadRegistry);
  const modelsByProviderAndId = new Map<string, ModelInfo>();
  for (const model of gateway.listModels()) {
    modelsByProviderAndId.set(`${model.provider}:${model.id}`, model);
  }
  const chatStateReader = createDrizzleChatStateReader(
    db,
    (modelId, provider, kind: ThreadKind, requestStartMs) => {
      const model = modelsByProviderAndId.get(`${provider}:${modelId}`) ?? null;
      const coldMs = cacheColdAt(model, kind, requestStartMs);
      return coldMs === null ? null : new Date(coldMs).toISOString();
    },
  );
  const chatHints = createDrizzleChatHintPublisher({
    db,
    chatStates: chatStateReader,
    wake: projectWakeHub,
    onError: (threadId, error) =>
      emitEvent(eventSink, {
        level: "warn",
        source: "threads.chat_hints",
        name: "project_chats_hint.failed",
        correlation: { threadId },
        payload: unknownToEventPayload(error),
      }),
  });
  const threadRepos = createDrizzleRepositories(
    db,
    workProjectionMutation,
    lineageScratch,
    chatStateReader,
    chatHints,
  );
  const journalReader = createDrizzleEventJournalReader(db);
  const journalWriter = createDrizzleEventJournalWriter(db);
  const { objectStore, localObjectStore } = createObjectStoreFromEnv();
  const notices = createDrizzleNoticePort(db);
  let workRepo: ProjectWorkRepository;
  const projectRepo = createDrizzleProjectRepository({
    db,
    fileAccessChanges,
    hints: projectHints,
    ensureNoWork: (projectId) => workRepo.ensureNoWork(projectId),
  });
  const spaceSlugs = createDrizzleSpaceSlugs(db);
  const workAuthorityResolver = createDrizzleProjectWorkAuthorityResolver(db);
  const accountSettings = createDrizzleAccountSettingsRepository({ db });
  const posthogApiKey = environment.FLOW_POSTHOG_API_KEY?.trim();
  const rawTelemetrySink: TelemetrySink = posthogApiKey
    ? createPostHogTelemetrySink({
        apiKey: posthogApiKey,
        host: environment.FLOW_POSTHOG_HOST?.trim() || undefined,
        onError: (error) =>
          emitEvent(eventSink, {
            level: "warn",
            source: "telemetry.posthog",
            name: "telemetry.error",
            payload: unknownToEventPayload(error),
          }),
      })
    : createNoopTelemetrySink();
  const telemetrySink = posthogApiKey
    ? createPreferenceGatedTelemetrySink(rawTelemetrySink, accountSettings)
    : rawTelemetrySink;
  const secretsSealingKey = resolveSecretsSealingKey(environment);
  const mcpClient = createProcessMcpClient((event) => {
    if (event.type !== "stderr")
      emitEvent(eventSink, {
        level: "info",
        source: "mcp.session",
        sensitivity: "safe",
        name: event.type === "session_started" ? "McpSessionStarted" : "McpSessionEnded",
        payload: (({ connectionId, version }) => ({ connectionId, settingsVersion: version }))(
          parseSessionKey(event.key),
        ),
      });
  });
  const scriptRunner = createQuickJsRunner();
  const mcpStore = createDrizzleConnectionStore({ db });
  const mcpConnections = createMcpConnections({
    store: mcpStore,
    client: mcpClient,
    addressRefusal: (url) => {
      const reason = addressRefusal(url);
      if (reason)
        emitEvent(eventSink, {
          level: "warn",
          source: "mcp.connection-address",
          name: "McpAddressRefused",
          payload: { host: url.hostname, reason },
        });
      return reason;
    },
    cipher: createTokenCipher(secretsSealingKey),
    sessionKey: (row) => sessionKey(row.accountId, row.id, row.settingsVersion),
    statusChanged: (row) =>
      projectWakeHub.publishToUser(row.accountId, (projectId) => ({
        type: "mcp-connections-hint",
        projectId: projectId as import("@meridian/contracts/runtime").ProjectId,
      })),
    failed: (cause, row) =>
      emitEvent(eventSink, {
        level: "warn",
        source: "mcp.connection-check",
        name: "McpConnectionCheckFailed",
        payload: { connectionId: row.id, ...unknownToEventPayload(cause) },
      }),
  });
  let wakeCreditBlockedForUser: ((userId: UserId) => void) | null = null;
  const creditLedger = createDrizzleCreditLedger(db);
  const stripeGateway = stripeReady(environment)
    ? createStripeBillingGateway({
        secretKey: environment.STRIPE_SECRET_KEY as string,
        webhookSecret: environment.STRIPE_WEBHOOK_SECRET as string,
      })
    : null;
  const billingDomain = createBillingDomain({
    ledger: creditLedger,
    byoUsageReader: createDrizzleByoUsageReader(db),
    stripeGateway,
    stripeCustomers: createStripeCustomerProvisioner({ db, stripeGateway }),
    env: environment,
    onSubscriptionStarted({ userId, entryId, stripeEventId }) {
      telemetrySink.capture({
        distinctId: userId,
        event: "subscription_started",
        properties: {
          ...(entryId ? { entryId } : {}),
        },
        ...(stripeEventId ? { uuid: stripeEventId } : {}),
      });
    },
  });
  const { service: billing, usagePolicy: billingUsage } = billingDomain;
  const anthropicBaseUrl = isProductionEnv
    ? undefined
    : environment.FLOW_ANTHROPIC_BASE_URL?.trim() || undefined;
  const providerCredentials = createProviderCredentialsService({
    store: createDrizzleProviderCredentialsStore(db),
    cipher: createSecretCipher(deriveSubkey(secretsSealingKey, "provider-credentials:v1")),
    backgroundTasks,
    baseUrls: anthropicBaseUrl ? { anthropic: anthropicBaseUrl } : undefined,
    onApiKeyActivated: (userId) => wakeCreditBlockedForUser?.(userId),
  });
  const modelAvailability = createWriterModelAvailability({
    gateway,
    flowBackedProviders,
    activeByoProvidersFor: async (userId) => {
      const accounts = await providerCredentials.listProviders(userId);
      return new Set(
        accounts
          .filter((account) => account.route === "api_key" && account.apiKey !== null)
          .map((account) => account.provider),
      );
    },
  });
  const connections = createConnections({
    service: mcpConnections,
    store: mcpStore,
    calls: createDrizzleCallStore({ db }),
    observeReply: (threadId, reply) => givenAddresses.add(threadId, addressesInReply(reply)),
    client: mcpClient,
    runner: scriptRunner,
    objectStore,
    repos: threadRepos,
    eventSink,
  });
  const recentDocuments = createDrizzleRecentDocumentsRepository({ db });
  const chainDeps = {
    threads: threadRepos.threads,
    agentRevisions,
  };
  const readChain = (threadId: ThreadId) => readAgentChain(chainDeps, threadId);
  const readPermission = (threadId: ThreadId) => readChainPermission(chainDeps, threadId);
  const ensureWorkDraft = (input: Omit<Parameters<typeof resolveOrCreateWorkDraft>[1], "notify">) =>
    runInDrizzleTransaction(
      db,
      {
        label: "work.resolve_or_create_draft",
        writeKeys: { projects: [input.projectId] },
        retryMissingWriteKeys: true,
      },
      () => resolveOrCreateWorkDraft(db, { ...input, notify: workProjectionMutation }),
    );
  const fileAccess = createFileAccess({
    facts: createDrizzleFileFacts(db),
    grants: createSpaceMemberGrants(db),
    readAgentChain: readChain,
    ensureAskDraft: ensureWorkDraft,
  });
  const objectRelease = createObjectRelease({
    objectStore,
    onFailure(key, error) {
      emitEvent(eventSink, {
        level: "warn",
        source: "storage.object-release",
        name: "object_delete.failed",
        payload: { key, error },
      });
    },
  });
  const linkScopes = createDrizzleDocumentLinkScopes({
    db,
    fileAccess,
    availability: projectContextAvailability,
    observer: createLinkScopeObserver(eventSink),
  });
  const presence = createPresenceRelay();
  const agentPresence = createAgentPresence(presence);
  const documentRemovals = createTrashRemovals(db);
  const documentOriginals = createDrizzleDocumentOriginals(db);
  const documentView = numberedView;
  const documentReadHints = createDocumentReadHints({
    db,
    backgroundTasks,
    wake: projectWakeHub,
    eventSink,
  });
  const documentSync = createCollabDomain({
    publishChatRow: chatHints.publishChatRow,
    documentView,
    db,
    agentCarets: agentPresence,
    aheadRegistrations: linkAheadRegistry,
    fileAccess,
    links: linkScopes,
    aheadRefs: linkAheadRegistry,
    eventSink,
    notices,
    workProjectionMutation,
    treeLists,
    removals: documentRemovals,
    onMoreDerivations: () => laneWake.wake("document-derivations"),
    documentReadHints,
    onLinksChanged: (projectId) => {
      void projectWakeHub.publish({ type: "notes-hint", projectId });
    },
  });
  const spaceMounts = createSpaceMounts(db, treeLists, fileAccessChanges);
  const extractToSpace = createExtractToSpace({
    db,
    projects: projectRepo,
    tree: treeLists,
    mounts: spaceMounts,
    fileAccess,
    documentSync,
    objectStore,
    release: objectRelease,
  });
  const contextPorts = createProductionUnifiedContextPortFactory({
    topPrimaryChats: createDrizzleTopPrimaryChatResolver(db),
    links: linkScopes,
    db,
    documentSync,
    treeLists,
    drafts: documentSync.drafts,
    pendingDraft: workProjectionMutation,
    copy: { documentSync, objectStore, release: objectRelease },
  });
  const uploadIntake = createUploadIntake({
    repository: createDrizzleUploadIntakeRepository(db, projectHints),
    content: createContextUploadContentPort(db, documentSync),
    objectStore,
    release: objectRelease,
    eventSink,
  });
  const uploadIdentity = createDrizzleUploadIdentityPort(db);
  const chatUploads = createDrizzleChatUploads(db);
  const figureAssets = createFigureAssetService({
    objectStore,
    documents: createDrizzleFigureDocumentRepository({ db }),
    signedUrlExpiresAt: () => new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  });
  const agentFilesHint = (
    userId: UserId | undefined,
    projectId: string | undefined,
    level: AgentsLevel,
  ) =>
    runAfterDrizzleCommit(() => {
      if (level === "project" && projectId) {
        projectWakeHub.publish({
          type: "agent-files-hint",
          projectId: projectId as import("@meridian/contracts/runtime").ProjectId,
        });
      } else if (level === "user" && userId) {
        projectWakeHub.publishToUser(userId, (id) => ({
          type: "agent-files-hint",
          projectId: id as import("@meridian/contracts/runtime").ProjectId,
        }));
      }
    });
  const levelFiles = createAgentLevelFiles({ db, documentSync, treeLists });
  const levels = createPackageLevels({ store: agentRevisions, levelFiles });
  const models = {
    modelFor: modelFor(gateway),
    offeredModels: offeredModelRows(gateway, flowBackedProviders),
    modelUnavailable: (model: string) =>
      agentModelUnavailableReasons(gateway, model, flowBackedProviders),
  };
  const modelsForUser = (userId: string) => modelAvailability.forUser(userId as UserId);
  const agentCatalog = createBoundAgentCatalog({
    ...models,
    modelsForUser,
    levels,
    store: agentRevisions,
  });
  const packageWorkspace = createPackageWorkspace({
    models,
    modelsForUser,
    levels,
    levelFiles,
    store: agentRevisions,
  });
  const packageStore = createDrizzlePackageStore(db, objectStore);
  const githubPackageFetcher = createGithubPackageFetcher({ token: environment.FLOW_GITHUB_TOKEN });
  const emitPackageStoreEvent = (event: PackageStoreEvent) =>
    emitEvent(eventSink, {
      level: "warn",
      source: "agent.package-store",
      name: event.name,
      payload: {
        sourceKind: event.locator.sourceKind,
        sourceKey: event.locator.sourceKey,
        revision: event.locator.revision,
        subpath: event.locator.subpath,
        ...unknownToEventPayload(event.error),
      },
    });
  const storedPackageFetcher = createStoredPackageFetcher({
    store: packageStore,
    upstream: githubPackageFetcher,
    onEvent: emitPackageStoreEvent,
  });
  const marketplaceStore = createDrizzleMarketplaceStore(db);
  const packageSourceRouter = createPackageSourceRouter({
    marketplace: marketplaceStore,
    store: packageStore,
    github: storedPackageFetcher,
  });
  const marketplacePublisher = createMarketplacePublisher({
    packageStore,
    marketplaceStore,
    githubFetcher: storedPackageFetcher,
  });
  const marketplace: AppServices["marketplace"] = {
    adminToken: environment.FLOW_MARKETPLACE_ADMIN_TOKEN,
    syncFromGithub: marketplacePublisher.syncFromGithub,
    syncCurated: (stop) =>
      syncCuratedPackages({
        stop,
        entries: curatedMarketplaceEntries as readonly CuratedPackageEntry[],
        publisher: marketplacePublisher,
        onError: (slug, error) =>
          emitEvent(eventSink, {
            level: "error",
            source: "agent.marketplace",
            name: "curated_sync.failed",
            payload: { slug, ...unknownToEventPayload(error) },
          }),
      }),
  };
  const agentFilesWrite =
    (label: string, userId: string, request: Pick<UpdateImportRequest, "level" | "projectId">) =>
    <T>(operation: () => Promise<T>) =>
      runInDrizzleTransaction(
        db,
        {
          label,
          writeKeys:
            request.level === "project"
              ? { projects: [request.projectId as string] }
              : { accounts: [userId] },
          retryMissingWriteKeys: true,
        },
        async () => {
          await confirmScopedEdits();
          return operation();
        },
      );
  const importAgentPackage = (
    userId: string,
    request: ImportPackageRequest,
    upload?: PackageUpload,
    runWrite: ImportWrite<PackageAction<ImportPackageResponse>> = agentFilesWrite(
      "agent.import",
      userId,
      request,
    ),
  ) =>
    packageWorkspace.importPackage({
      fetcher: packageSourceRouter,
      userId,
      request,
      ...(upload && { uploadedTree: (budget) => readUploadedPackage(upload, budget) }),
      runWrite,
    });
  const agentImports: AppServices["agentImports"] = {
    async checkUpdates(userId, projectId) {
      const { packages } = await packageWorkspace.files(userId, { projectId });
      return checkPackageUpdates(packageSourceRouter, packages);
    },
    inspect: (userId, request, upload, canEditSpace) =>
      packageWorkspace.inspectImport({
        canEditSpace,
        fetcher: packageSourceRouter,
        userId,
        request,
        ...(upload && { uploadedTree: (budget) => readUploadedPackage(upload, budget) }),
      }),
    import: (userId, request, upload, runWrite) =>
      importAgentPackage(userId, request, upload, runWrite),
    update: (userId, request, runWrite) =>
      packageWorkspace.updateImport({
        userId,
        request,
        fetcher: packageSourceRouter,
        runWrite,
      }),
  };
  const ensureWritingPack = createWritingPackInstaller({
    db,
    importPackage: async (userId, request) => {
      const { response, inverse } = await importAgentPackage(userId, request);
      if (inverse && "publication" in inverse && inverse.publication)
        agentFilesHint(userId as UserId, request.projectId, request.level);
      return response;
    },
    onFailure: (userId, error, code) =>
      emitEvent(eventSink, {
        level: "warn",
        source: "agent.writing-pack",
        name: "install.failed",
        payload: {
          userId,
          ...unknownToEventPayload(error),
          ...(code ? { failureCode: code } : {}),
        },
      }),
  });
  const users = createDrizzleUserRepository({ db });
  const createSeededProject = (input: CreateProjectWithTemplateInput) =>
    createProject(
      {
        db,
        projects: projectRepo,
        documents: documentSync,
        treeLists,
      },
      input,
    );
  const provisionUser = (user: ResolvedExternalUser) =>
    provisionAuthenticatedUser(user, {
      users,
      ensureWritingPack,
      telemetry: telemetrySink,
    });
  workRepo = createDrizzleProjectWorkRepository({
    db,
    projectionMutation: workProjectionMutation,
    lineageScratch,
    hints: projectHints,
    arrivals: linkAheadRegistry,
  });
  const summarizerModel = MODEL_REGISTRY.compactionSummarizerModel;

  const documentTrash = createDrizzleDocumentTrash({
    db,
    objectStore,
    eventSink,
    purges: documentSync.documentPurgeDisposal,
    collab: {
      endRooms: documentSync.endDocumentRooms,
      evidence: documentSync.modelEvidence(),
    },
    tree: treeLists,
  });
  const tree = createTreeReader(db);
  const documentLinks = createDocumentLinkResolver({
    db,
    tree,
    workAuthorityResolver,
    history: createDrizzleDocumentLinkHistory(db),
    lineages: createDrizzleScratchLineages(db),
    chats: createDrizzleChatUploadsOwners(db),
    uploadAt: async (at) => (await loadChatUploadRows(db, at))[0],
  });
  const rateSource = registryTokenRateSource();
  const modelCall = createModelCall({
    gateway,
    openrouterGateway,
    flowBackedProviders,
    providerCredentials,
    credits: billingUsage,
    rateSource,
    margin: BILLING_MARGIN,
    resolveModel(id) {
      const model = resolveDispatchModel(id);
      if (!model) return undefined;
      return { model, writer: findModelTokenRate(model.provider, model.id, rateSource).writer };
    },
  });
  const modelRequestDebug = createModelRequestDebugStore({ enabled: debugPaths, eventSink });

  const loroGateway = createLoroGateway({
    fileAccess,
    fileAccessChanges,
    rooms: documentSync.rooms,
    trees: createTreeRooms({ treeLists, eventSink }),
    documents: {
      roomRemoval: documentSync.roomRemoval,
      schemaVersion: documentSync.documentSchemaVersion,
      onRoomsEnded: documentSync.onRoomsEnded,
    },
    eventSink,
    presence,
  });

  const shutdown = { started: false };
  const runClaim = wakeOnContendedRelease(rawRunClaim, (threadId) => {
    backgroundTasks.track(
      wakeIfRunnable(threadId).catch((error) =>
        emitEvent(eventSink, {
          level: "warn",
          source: "runtime.wake",
          name: "contended_release_wake.failed",
          correlation: { threadId },
          payload: unknownToEventPayload(error),
        }),
      ),
      "contended claim release wake",
    );
  });
  const threadEventHub = createThreadEventHub({
    journalReader,
    journalWriter,
    eventSink,
    scheduleAfterCommit: runAfterDrizzleCommit,
    onLifecycleCommitted: (threadId) => {
      chatHints.publishChatRow(threadId);
    },
  });
  const importOrganizer = createProductionImportOrganizer({
    db,
    objects: objectStore,
    eventSink,
    documents: documentSync,
    reveal: createDrizzleContextImportReveal({
      db,
      tree: treeLists,
      ahead: linkAheadRegistry,
    }),
    attachImportedComments: (commentIds) => comments.attachImportedComments(commentIds),
    comments: {
      importDocxComments: (input) => comments.importDocxComments(input),
      anchorCommentsInDraft: (input) => comments.anchorCommentsInDraft(input),
    },
    pendingDraft: workProjectionMutation,
  });
  const readSpaceInstructions = createSpaceInstructionsReader({ db, documentSync });
  const workContext = createWorkContextReader({
    listDrafts: (workId) => workDraftSummaries(db, workId),
    threads: threadRepos.threads,
    works: workRepo,
    topPrimaryChats: contextPorts.topPrimaryChats,
    listSpaceMounts: ({ spaceId, userId }) => contextSpaceMounts(db, spaceId, userId),
    readInstructions: readSpaceInstructions,
  });
  const toolRegistry = createToolRegistry();
  let runner: TurnRunner;
  const devAuthUser = resolveDevAuthUser(environment);
  const connectedApps = createDrizzleConnectedAppStore({ db });
  const connectedAppEvents = createConnectedAppEvents({
    db,
    store: createDrizzleEventSubscriptionStore({
      db,
      cipher: createSecretCipher(deriveSubkey(secretsSealingKey, "mcp-event-webhooks:v1")),
    }),
    connectedApps,
    threads: threadRepos.threads,
    spaceSlugs,
    selectPending: (threadId) => delivery.selectPending(threadId),
    eventSink,
    track: (work, name) => void backgroundTasks.track(work, name),
    allowLoopbackCallbacks: devAuthUser !== null,
  });
  const inboxWaker = createInboxWaker(
    {
      threads: threadRepos.threads,
      runner: { startDrain: (id) => runner.startDrain(id) },
      clientWaker: connectedAppEvents.clientWaker,
    },
    eventSink,
  );
  let preExpiryWake: PreExpiryWakeScheduler | undefined;
  const publishThreadStatus = async (threadId: ThreadId) => {
    const [status, runningTurnId] = await Promise.all([
      rawRunClaim.read(threadId),
      rawRunClaim.readRunningTurnId(threadId),
    ]);
    await threadEventHub.appendEvent(threadId, {
      type: "thread.status",
      threadId,
      status,
      runningTurnId,
    });
    if (status.kind === "asleep") preExpiryWake?.reset(threadId);
  };
  let publishReport:
    | ((childThreadId: ThreadId, executionTurnId: TurnId) => Promise<unknown>)
    | undefined;
  const stopThreads = async (threadIds: readonly ThreadId[]) => {
    const stopped = await runner.stopThreads(threadIds);
    runAfterDrizzleCommit(() => {
      for (const threadId of stopped) agentPresence.deleted(threadId);
    });
  };
  const commandResolver: CommandResolver = {
    resolveCommand: (key) => documentSync.modelEdits().resolve(key),
  };
  const recoverCommands = createCommandRecovery({
    repos: threadRepos,
    eventWriter: threadEventHub,
    toolRegistry,
    commands: commandResolver,
  });
  const flowMcpTokens = createFlowMcpTokens(secretsSealingKey);
  const modelMaker: ModelMaker = (id) => (id ? registeredModels.get(id)?.maker : undefined);
  const sandbox = createSandboxFromEnv(environment, {
    eventSink,
    debit: (input) => creditLedger.debit(input),
  });
  const hostedHarness = createHostedClaudeFromEnv(environment, {
    sandboxHost: sandbox?.sandboxHost,
    mintMcpToken: (scope, ttlMs) => flowMcpTokens.mint(scope, ttlMs),
    commands: commandResolver,
  });
  const delivery = createDrizzleRuntimeDelivery(db, {
    backgroundTasks,
    toolRegistry,
    recoverCommands,
    onGenerationCompleted(event) {
      telemetrySink.capture({
        distinctId: event.userId,
        event: "ai_generation_completed",
        properties: {
          threadKind: event.threadKind,
          outcome: event.outcome,
          model: event.model,
          provider: event.provider,
          responseCount: event.responseCount,
          costMillicredits: event.costMillicredits,
        },
      });
    },
    repos: threadRepos,
    eventWriter: threadEventHub,
    hostedHarness,
    runClaim,
    notices,
    inboxWaker,
    onExecutionCancelled(threadId, executionId) {
      runner.abortExecution(threadId, executionId);
    },
    workContext,
    publishStatus: publishThreadStatus,
    async publishFinalizedReports(reports) {
      if (!publishReport) throw new Error("Report publisher is not initialized");
      for (const report of reports)
        await publishReport(report.childThreadId, report.executionTurnId);
    },
  });
  const wakeIfRunnable = createWakeIfRunnable({ delivery, inboxWaker, shutdown });
  const enqueueSystemMessage = async (input: {
    threadId: ThreadId;
    text: string;
    idempotencyKey: string;
    source: string;
  }) => {
    await delivery.withThreadLock(input.threadId, async (producer) => {
      await producer.enqueue({
        threadId: input.threadId,
        intent: "message",
        provenance: { kind: "system", source: input.source },
        body: { kind: "text", text: input.text },
        idempotencyKey: input.idempotencyKey,
      });
    });
    await wakeIfRunnable(input.threadId);
  };
  preExpiryWake = createPreExpiryWakeScheduler({
    enqueueSystemUpdate: enqueueSystemMessage,
    async isThreadRunning(threadId) {
      return (await runClaim.holder(threadId)) !== null;
    },
    async resolveKvCacheTtlSeconds(threadId) {
      const thread = await threadRepos.threads.findById(threadId);
      if (!thread) return null;
      const modelId = await threadModelId({
        thread,
        agentRevisions,
        agentCatalog,
        gateway,
      });
      const model = modelInfo(gateway, modelId);
      return cacheTtlSeconds(model?.promptCache, thread.kind);
    },
    onError(error, context) {
      emitEvent(eventSink, {
        level: "warn",
        source: "runtime.loop",
        name: "pre_expiry_wake.error",
        correlation: { threadId: context.threadId },
        payload: {
          ...(context.contributor ? { contributor: context.contributor } : {}),
          phase: context.phase,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    },
  });
  const sandboxTaskManager = sandbox
    ? createSandboxTaskManager({
        ...(sandbox.taskPolicy ? { policy: sandbox.taskPolicy } : {}),
        preExpiryWake,
        updateToolResultBlock: createSandboxToolResultUpdater({
          repos: threadRepos,
          eventWriter: threadEventHub,
        }),
        enqueueSystemUpdate: ({ threadId, text, idempotencyKey }) =>
          enqueueSystemMessage({ threadId, text, idempotencyKey, source: "sandbox_task" }),
        onError(error, context) {
          emitEvent(eventSink, {
            level: "warn",
            source: "runtime.sandbox",
            name: "sandbox_task.error",
            correlation: { threadId: context.threadId },
            payload: {
              ...(context.taskId ? { taskId: context.taskId } : {}),
              phase: context.phase,
              message: error instanceof Error ? error.message : String(error),
            },
          });
        },
      })
    : undefined;
  const chatMedia = createChatMedia({
    identities: uploadIdentity,
    objects: objectStore,
  });
  const comments = createComments({
    db,
    lists: treeLists,
    tree,
    collab: documentSync,
    files: fileAccess,
    hint: documentReadHints.hint,
  });
  const agentCommands = createAgentCommands(db, agentFilesHint);
  const coreToolDeps = {
    comments,
    documentView,
    threads: threadRepos.threads,
    contextPorts,
    documentSync,
    threadWorks: threadRepos.threadWorks,
    works: workRepo,
    workAuthorityResolver,
    drafts: documentSync,
    resolveDraftReference: (input: Parameters<typeof resolveDraftReference>[1]) =>
      resolveDraftReference(db, input),
    resolveOrCreateWorkDraft: ensureWorkDraft,
    controls: delivery,
    transaction: threadRepos.transaction,
    stopThreads,
    eventSink,
    objectStore,
    release: objectRelease,
    fileAccess,
    agentRevisions,
    agentCatalog,
    readAgentChain: readChain,
    readChainPermission: readPermission,
    shownLinks: documentSync.modelEvidence(),
    bashRunner: createWorkerBashRunner(),
    sandboxHost: sandbox?.sandboxHost,
    sandboxTaskManager,
    isSubscribed: billingUsage.isSubscribed,
    documentRemovals,
    chatUploads,
    documentTrash,
    packageWorkspace,
    agentCommands,
  };
  const asks = createAskService({
    repos: threadRepos,
    eventWriter: threadEventHub,
    delivery,
  });
  for (const registration of createModelToolRegistrations(coreToolDeps)) {
    toolRegistry.register(registration);
  }
  for (const registration of createInspectionToolRegistrations({
    repos: threadRepos,
    statusReader: rawRunClaim,
    registry: toolRegistry,
    async tokenizer(caller) {
      const modelId = await threadModelId({
        thread: caller,
        agentRevisions,
        agentCatalog,
        gateway,
      });
      const model = modelInfo(gateway, modelId);
      if (!model)
        return {
          ok: false,
          error: meridianErrorFromSystem("model_unavailable", `Model not found: ${modelId}`),
        };
      return model.tokenizer;
    },
  }))
    toolRegistry.register(registration);
  for (const registration of createSpawnToolRegistrations()) {
    toolRegistry.register(registration);
  }
  for (const registration of createMcpToolRegistrations(connections)) {
    toolRegistry.register(registration);
  }
  for (const registration of createWebToolRegistrations({
    web,
    given: givenAddresses,
    content: createWebContent(objectStore, documentView),
    threads: threadRepos.threads,
    reserveSearch: billingUsage.reserveWebSearch,
  })) {
    toolRegistry.register(registration);
  }
  const toolExecutor = createToolExecutor(toolRegistry, commandResolver, eventSink);
  const mediaResolver = createContextMediaResolver({
    fileAccess,
    identities: uploadIdentity,
    availability: projectContextAvailability,
    objects: objectStore,
    eventSink,
  });
  const readActivity = (threadId: ThreadId) =>
    readThreadActivity(
      {
        threads: threadRepos.threads,
        statusReader: rawRunClaim,
        executionReports: threadRepos.executionReports,
      },
      threadId,
    );
  const refreshSubagentActivity = createSubagentActivityRefresher({
    findThread: (id) => threadRepos.threads.findById(id),
    eventWriter: threadEventHub,
    readActivity,
    eventSink,
  });
  const reportPublisher = createReportPublisher({
    repos: threadRepos,
    eventWriter: threadEventHub,
    delivery,
    eventSink,
  });
  publishReport = reportPublisher.publish;
  const workPurger = createDrizzleWorkPurger({
    db,
    objectStore,
    eventSink,
    drafts: documentSync.workDraftDisposal,
    collab: {
      endRooms: documentSync.endDocumentRooms,
      evidence: documentSync.modelEvidence(),
    },
    tree: treeLists,
    works: workProjectionMutation,
  });
  const orphanRepair = createOrphanReportRepair({
    toolRegistry,
    inbox: delivery,
    settleStaleExecution: delivery.settleStaleExecution,
    retireOrphanedReply: delivery.retireOrphanedReply,
    clearOrphanedTurn: delivery.clearOrphanedTurn,
    repos: threadRepos,
    eventWriter: threadEventHub,
    recoverCommands,
    authority: runClaim,
    publisher: reportPublisher,
    eventSink,
  });
  wakeCreditBlockedForUser = (userId: UserId) => {
    backgroundTasks.track(
      (async () => {
        const threadIds = await delivery.pendingCreditBlockedThreadsForUser?.(userId);
        if (!threadIds || threadIds.length === 0) return;
        const live = await runClaim.readMany(threadIds);
        await Promise.all(
          threadIds.map((threadId) => (live.has(threadId) ? undefined : inboxWaker.wake(threadId))),
        );
      })(),
      "wake credit-blocked threads on payer activation",
    );
  };
  let wakeCursor: ThreadId | undefined;
  const recovery = {
    async scanWakes() {
      const page = await sweepWakes({
        delivery,
        authority: runClaim,
        inboxWaker,
        limit: WAKE_SWEEP_LIMIT,
        afterThreadId: wakeCursor,
      });
      wakeCursor = page.cursor;
      return page.count;
    },
    repairOrphans: () => orphanRepair.sweep(WAKE_SWEEP_LIMIT),
    ringConnectedApps: () => connectedAppEvents.sweep(),
    publishReports: () => reportPublisher.sweep(WAKE_SWEEP_LIMIT),
    purgeWorks: () => workPurger.sweep(),
    purgeDocuments: () => documentTrash.purge(),
    purgeDiscards: () => documentSync.draftReview.purgeDiscards(),
  };
  const admissionRecords = createDrizzleAdmissionRecords(db);
  const admissionProducer = createWriterTurnProducer({
    inbox: delivery,
    persistence: {
      repos: threadRepos,
      eventWriter: threadEventHub,
      savepoint: (operation) => runInDrizzleSavepoint(db, operation),
    },
    hub: threadEventHub,
    runner: { getRunningTurn: (id) => runner.getRunningTurn(id) },
    turns: threadRepos.turns,
    delivery,
    asks,
    records: admissionRecords,
    givenAddresses,
    threadHasLiveWork: (threadId) => threadHasLiveWork(db, threadId),
    attachDocument: (threadId, documentId, relationship) =>
      threadRepos.threadDocuments.attach(threadId as never, documentId, relationship),
  });
  const userTurnAdmission = createUserTurnAdmission({
    chatMedia,
    records: admissionRecords,
    availability: projectContextAvailability,
    async threadProject(threadId, actorUserId) {
      return (await requireThreadOwner(threadRepos, threadId, actorUserId, { send: true }))
        .projectId;
    },
    topPrimaryChatId: async (threadId) =>
      (await contextPorts.topPrimaryChats.resolveTopPrimaryChat(threadId as ThreadId))?.chatId ??
      null,
    authorizeActivatedSkills: activatedSkillAuthorizer({
      threads: threadRepos.threads,
      agentCatalog,
      agentRevisions,
    }),
    producer: admissionProducer,
  });
  const childRunDriver = createChildRunDriver({
    backgroundTasks,
    orchestrator: { prepare: (input) => runner.prepare(input) },
    repos: { executionReports: threadRepos.executionReports },
    // The live hub, not the bare journal writer: background lifecycle must reach
    // subscribers at append time, in append order. A notifier-relayed write lands
    // after later in-process appends and is dropped as stale by the WS cursor.
    eventWriter: threadEventHub,
    readActivity,
    eventSink,
  });
  const childRunCoordinator = createChildRunCoordinator({
    readDraftLabel: (draftId) => readDraftLabel(db, draftId),
    resolveDraftReference: (input) => resolveDraftReference(db, input),
    driver: childRunDriver,
    delivery,
    wakes: runClaim,
    modelUnavailable: (model) => agentModelUnavailableReasons(gateway, model, flowBackedProviders),
    modelsForByoProviders: (activeByo) => modelAvailability.forActiveByoProviders(activeByo),
    modelFor: modelFor(gateway),
    repos: {
      threads: threadRepos.threads,
      turns: threadRepos.turns,
      subagentThreads: threadRepos.threads,
      transaction: threadRepos.transaction,
    },
    resolveWorkMembership: (input) =>
      resolveWorkMembership({ workRepo, threadWorks: threadRepos.threadWorks }, input),
    eventWriter: threadEventHub,
    readActivity,
    agentRevisions,
    agentCatalog,
    eventSink,
  });
  const completeOnboardingWithSlug = async (input: CompleteOnboardingInput) => {
    const completed = await completeOnboarding(
      { db, users, documents: documentSync, treeLists, createProject: createSeededProject },
      input,
    );
    const slug = await spaceSlugs.issue(completed.project.id);
    telemetrySink.capture({
      distinctId: input.userId,
      event: "space_created",
      properties: { template: completed.template },
    });
    return { ...completed, slug };
  };
  const flowMcp = createFlowMcpServer({
    completeOnboarding: completeOnboardingWithSlug,
    tokens: flowMcpTokens,
    users,
    provisionUser,
    resolveWorkOsUser: resolveWorkOsUserById,
    projects: projectRepo,
    spaceSlugs,
    workRepo,
    threadRepos,
    blocks: threadRepos.blocks,
    documentEvidence: documentSync.modelEvidence(),
    workContext,
    agentRevisions,
    agentCatalog,
    toolRegistry,
    toolExecutor,
    mediaResolver,
    delivery,
    childRunCoordinator,
    providerCredentials,
    eventSink,
    connectedApps,
    events: connectedAppEvents,
    oauth: resolveFlowMcpOAuthConfig(environment),
    devAuth: devAuthUser
      ? {
          enabled: true,
          token: environment.FLOW_DEV_MCP_TOKEN?.trim() || undefined,
          defaultExternalUserId: devAuthUser.externalId,
        }
      : { enabled: false },
  });
  const orchestratorDeps: Parameters<typeof createOrchestrator>[0] = {
    backgroundTasks,
    shutdown,
    summarizer: createConversationSummarizer({
      keepOpenInstructions: keepOpenInstructions(documentView),
      gateway,
      modelCall,
      eventSink,
      prefixCacheStateFor: createPrefixCacheStateService({ repos: threadRepos })
        .prefixCacheStateFor,
      modelRequestDebug,
      toolRegistry,
      compactionPolicyFor,
      flowBackedProviders,
      config: { model: summarizerModel },
    }),
    headSeq: (id: ThreadId) => threadEventHub.headSeq(id),
    onRunStarted: refreshSubagentActivity,
    onRunSettled(threadId: ThreadId) {
      refreshSubagentActivity(threadId);
      agentPresence.settled(threadId);
    },
    agentPresence,
    lineage: createLineageCancellation({
      transaction: (operation) => threadRepos.transaction(() => asMultiThreadLocker(operation)),
      threads: threadRepos.threads,
      runClaim,
      delivery,
      asks,
      askRows: threadRepos.asks,
      reports: threadRepos.executionReports,
      refreshActivity: refreshSubagentActivity,
      afterCommit: runAfterDrizzleCommit,
    }),
    afterCommit: runAfterDrizzleCommit,
    askRequests: asks,
    reports: { publish: reportPublisher.publish },
    gateway,
    referenceReader: createReferenceReader(coreToolDeps, chatMedia),
    documentEvidence: documentSync.modelEvidence(),
    documentRevisions: createDocumentRevisions({
      links: linkScopes,
      threads: threadRepos.threads,
      documents: documentSync,
      threadWorks: coreToolDeps.threadWorks,
      works: coreToolDeps.works,
      fileAccess,
      readAgentChain: readChain,
    }),
    toolExecutor,
    repos: threadRepos,
    eventWriter: threadEventHub,
    agentRevisions,
    agentCatalog,
    toolRegistry,
    workContext,
    connections,
    childRunCoordinator,
    billingUsage,
    modelCall,
    eventSink,
    wakeIfRunnable,
    modelRequestDebug,
    delivery,
    runClaim,
    mediaResolver,
    openrouterGateway,
    promptHintsFor,
    compactionPolicyFor,
    modelMaker,
    providerCredentials,
    hostedHarness,
  };
  const orchestrator = createOrchestrator(orchestratorDeps);
  runner = orchestrator;
  const handoffSeedRenderer = createHandoffSeedRenderer({
    repos: threadRepos,
    registry: toolRegistry,
  });

  const app: AppServices = {
    comments,
    noteLinks: createNoteLinks({
      db,
      collab: documentSync,
      files: fileAccess,
      projects: projectRepo,
    }),
    projectExport: createProjectExport({
      snapshot: createDrizzleExportSnapshotStore(db),
      pendingDocuments: {
        count: (projectId, accountId) =>
          documentSync.draftReview.pendingDocumentCount(projectId, accountId),
      },
      documents: exportDocumentsFrom(documentSync),
      files: fileAccess,
      objects: objectStore,
    }),
    gateway,
    promptHintsFor,
    compactionPolicyFor,
    loroGateway,
    threadRepos,
    journalReader,
    journalWriter,
    threadEventHub,
    threadRuntime: createThreadRuntimeService({
      statusReader: rawRunClaim,
      threads: threadRepos.threads,
      executionReports: threadRepos.executionReports,
      readRunState: (threadId) => readRunStateAtHead(db, threadId),
    }),
    documentSync,
    commands: createCommandStore(db),
    treeLists,
    spaceMounts,
    extractToSpace,
    liveDocuments: tree,
    contextPorts,
    openImports: (userId) => listOpenImports(db, userId),
    importOrganizer,
    laneWake,
    imports: (projectId, _userId) =>
      createProductionImportService(
        {
          db,
          objects: objectStore,
          eventSink,
          wake: { wake: () => laneWake.wake("import-organize") },
        },
        projectId,
      ),
    documentOriginals,
    documentTrash,
    projectContextAvailability,
    documentAddresses: createDocumentAddressResolver({
      locations: createDrizzleDocumentAddressStore(db),
      availability: projectContextAvailability,
    }),
    projectWakeHub,
    documentLinks,
    linkScopes,
    projectRepo,
    spaceSlugs,
    createProject: createSeededProject,
    completeOnboarding: completeOnboardingWithSlug,
    ensurePersonalSpace: async (userId) => {
      const space = await ensurePersonalSpace(db, userId);
      return { id: space.id as ProjectId, name: space.name };
    },
    spaceSharing: createDrizzleSpaceSharing({
      db,
      projects: projectRepo,
      changes: fileAccessChanges,
      hints: projectHints,
    }),
    users,
    provisionUser,
    workRepo,
    workAuthorityResolver,
    workContext,
    billing,
    agentRevisions,
    packageWorkspace,
    agentCommands,
    agentCatalog,
    agentUploadStaging: createAgentUploadStaging(objectStore),
    agentCommandHistory: createAgentCommandHistory(db, packageWorkspace),
    previewThreadSwap: (thread, candidate, actorId) =>
      previewThreadSwap(
        {
          repos: threadRepos,
          resolveCandidateSetup: agentCatalog.previewThreadAgent,
          resolveDispatchModel,
          defaultModel,
          offeredModel: (id) => registeredModels.get(id),
          rateSource,
          margin: BILLING_MARGIN,
          modelMaker,
          readActiveRoute: providerCredentials.readActiveRoute,
          hostedHarness,
        },
        thread,
        candidate,
        { actorId },
      ),
    agentImports,
    marketplace,
    eventSink,
    eventQuery: input.eventQuery,
    telemetrySink,
    rawTelemetrySink,
    accountSettings,
    providerCredentials,
    modelAvailability,
    mcpConnections,
    connectedApps,
    connections,
    recentDocuments,
    orchestrator,
    runner,
    stopThreads,
    delivery,
    asks,
    recovery,
    handoffSeedRenderer,
    userTurnAdmission,
    runClaim,
    toolRegistry,
    toolExecutor,
    sandboxTaskManager,
    flowMcp,
    modelRequestDebug,
    mockModelScript: debugPaths ? (mockScript ?? null) : null,
    debugPaths,
    objectStore,
    localObjectStore,
    uploadIntake,
    uploadIdentity,
    chatUploads,
    figureAssets,
    fileAccess,
    fileAccessChanges,
    notices,
    async shutdown() {
      runner.beginShutdown();
      const drainDeadline = Date.now() + APP_DRAIN_DEADLINE_MS;
      const gatewayDrained = loroGateway.drain();
      // Producers close before derivations stop and background work drains, so a final room flush
      // cannot schedule DB work after drain returned; a producer failure must not skip the drain.
      const producersClosed = settleCleanups([
        () => gatewayDrained.finally(() => documentSync.dispose()),
        () => scriptRunner.close(),
        () => mcpClient.close(),
        async () => connectedAppEvents.closeStreams(),
      ]);
      const producersSettled = producersClosed.catch(() => {});
      await settleCleanups([
        () => producersClosed,
        () => producersSettled.then(() => documentSync.documentDerivations.stop()),
        async () => {
          await producersSettled;
          const timeoutMs = drainDeadline - Date.now();
          try {
            if (!(await backgroundTasks.drain(timeoutMs))) {
              emitEvent(eventSink, {
                level: "warn",
                source: "runtime.background-work",
                name: "shutdown.drain_timed_out",
                payload: {
                  pendingCount: backgroundTasks.pendingCount,
                  pendingTasks: backgroundTasks.pendingTasks,
                  timeoutMs,
                },
              });
              throw new Error("Runtime background work did not drain before its deadline");
            }
          } finally {
            agentPresence.dispose();
            presence.dispose();
            await settleCleanups([
              () => {
                preExpiryWake?.close();
                return Promise.resolve();
              },
              () => sandboxTaskManager?.close() ?? Promise.resolve(),
              () => hostedHarness?.close() ?? Promise.resolve(),
              () => sandbox?.close() ?? Promise.resolve(),
              () => flowMcp.close(),
              () => rawTelemetrySink.shutdown(),
            ]);
          }
        },
      ]);
    },
  };
  return {
    app,
    listenForFileAccessChanges: fileAccessChanges.listen,
    listenForConnectedAppInbox: connectedAppEvents.listen,
    listenForTreeChanges: treeLists.listen,
    fixtures: {
      rawRunClaim,
      linkAheadRegistry,
      createSubagent: threadRepos.threads.createSubagent,
    },
  };
}

function exportDocumentsFrom(documents: Pick<CollabDomain, "readForExport">): ExportDocumentReader {
  return {
    async readForExport(documentId, scope) {
      const result = await documents.readForExport(documentId, scope);
      return result.ok
        ? {
            ok: true,
            value: result.value.markdown,
            commentQuotes: result.value.commentQuotes,
            chapterRef: result.value.chapterRef,
          }
        : result;
    },
  };
}
