import { sameAgent } from "@meridian/contracts/agents";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type {
  Block,
  PromptBake,
  PromptBakeWorkBinding,
  Thread,
  ThreadWorkBinding,
  Turn,
} from "@meridian/contracts/threads";
import type { Gateway, GenerateRequest, ModelInfo, Tool } from "@meridian-flow/runtime/gateway";
import type { EventSink } from "../../observability/index.js";
import { type AgentRevisionStore, listedForSpawn } from "../../packages/index.js";
import type {
  PromptBakeContent,
  PromptBakeRepository,
  ThreadMediaInclusionRepository,
} from "../../threads/index.js";
import {
  bakedToolSurface,
  bakeIdInEffect,
  declaredTools,
  findCutoffOwnerThreadId,
  type HeldToolSurface,
  hashPromptBakeContent,
  heldSurfaceAt,
  type MediaContextBreak,
  toolDefinitionHashes,
  WorkUpdateMetadataCodec,
  WriteModeSwitchMetadataCodec,
} from "../../threads/index.js";
import type { ConnectionBake, ConnectionsPort } from "../ports/connections.js";
import { type MediaResolverPort, unavailableMediaResolver } from "../ports/media-resolver.js";
import {
  followedThreadBinding,
  type ResolveAgentThreadTurnContextInput,
  resolveAgentThreadTurnContext,
} from "../tools/agent-thread-context.js";
import {
  resolveThreadModelAvailableSkills,
  resolveThreadPreloadedSkills,
} from "./available-skills.js";
import {
  type CompactionPolicy,
  type CompactionTrigger,
  type ProjectedActiveHistory,
  projectActiveHistory,
  resolveCompactionTrigger,
} from "./compaction/index.js";
import {
  assembleComposedSystemPrompt,
  isThreadPromptFrozen,
  type NamedSubagentListing,
} from "./composed-system-prompt.js";
import {
  buildContext,
  connectionCallKey,
  turnsWithUnfinishedConnectionCalls,
} from "./context-builder.js";
import {
  type CompactionMediaProjectionMode,
  type MediaInclusionDecision,
  mediaUnitKey,
  projectMediaBlocksForModel,
} from "./media-context.js";
import { linkWindowAt } from "./media-link-window.js";
import { renderPromptHints } from "./model-hints.js";
import { linkWindowSeconds, promptCacheRetentionFor } from "./prefix-cache-state.js";
import type { PromptHintName } from "./prompt-hint-catalog.js";
import { attachedSpacesInstruction } from "./system-instructions/runtime-uris.js";
import { reasoningBeforeAgentSwap } from "./thread-setup.js";
import { compareToolSurface, type PendingToolUpdate } from "./tool-updates.js";
import {
  type RenderedWorkContext,
  type WorkContextReader,
  workContextHashOf,
} from "./work-context.js";

export interface AssembleNextTurnContextInput {
  thread: Thread;
  turns: Turn[];
  blocks: Block[];
  agentRevisions: Pick<AgentRevisionStore, "readThreadBinding" | "readSource" | "readRevision">;
  agentCatalog: ResolveAgentThreadTurnContextInput["agentCatalog"];
  agentContext?: Awaited<ReturnType<typeof resolveAgentThreadTurnContext>>;
  threads: Parameters<typeof resolveAgentThreadTurnContext>[0]["threads"];
  toolRegistry: Parameters<typeof resolveAgentThreadTurnContext>[0]["toolRegistry"];
  gateway: Pick<Gateway, "getDefaultModel" | "listModels">;
  promptHintsFor: (modelId: string | undefined) => readonly PromptHintName[];
  compactionPolicyFor: (modelId: string | undefined) => CompactionPolicy;
  mediaResolver?: MediaResolverPort;
  mediaLinkWindowSeconds?: number;
  mediaInclusions?: Pick<ThreadMediaInclusionRepository, "findForTurns">;
  mediaProjectionMode?: CompactionMediaProjectionMode;
  signal?: AbortSignal;
  persistMediaProjection?: (input: {
    afterTurnId: TurnId | null;
    afterTurnPosition: number | null;
    mediaProjectionMode?: CompactionMediaProjectionMode;
    decisions: readonly MediaInclusionDecision[];
    breaks: readonly MediaContextBreak[];
  }) => Promise<{ turns: Turn[]; blocks: Block[] }>;
  baseTools?: Tool[];
  persistBake?: boolean;
  allowPromptRebake?: boolean;
  promptBakes: Pick<PromptBakeRepository, "findById">;
  bakeInitialPrompt?: (
    threadId: ThreadId,
    input: PromptBakeContent,
  ) => Promise<{ thread: Thread; bake: PromptBake }>;
  workContext: WorkContextReader;
  currentWork?: RenderedWorkContext;
  syncSetup?: boolean;
  listSpaceMounts?: (scope: {
    spaceId: string;
    userId: string;
  }) => Promise<readonly { alias: string; mode: "read" | "edit" }[]>;
  connections?: ConnectionsPort;
  eventSink?: EventSink;
}

export interface AssembledNextTurnContext {
  thread: Thread;
  workBinding?: ThreadWorkBinding;
  agentSlug: string | null;
  systemPrompt: string;
  livePaths?: string;
  declaredTools: Tool[];
  agentContext: NonNullable<AssembleNextTurnContextInput["agentContext"]>;
  gatewayParams: Pick<GenerateRequest, "model" | "reasoning">;
  resolvedModel: ModelInfo | null;
  promptHints: readonly PromptHintName[];
  baked: boolean;
  held: HeldToolSurface;
  pendingToolUpdate?: PendingToolUpdate;
  pendingSetupSync?: PendingSetupSync;
  compactionTrigger: CompactionTrigger | null;
  pendingBake?: {
    kind: "initial" | "swap";
    content: PromptBakeContent;
    refreshedWorkBinding?: ThreadWorkBinding;
  };
  generateRequest: Pick<
    GenerateRequest,
    "messages" | "tools" | "model" | "reasoning" | "promptCacheKey" | "promptCacheRetention"
  >;
  activeHistory: ProjectedActiveHistory;
  creditedBlockIds: ReadonlySet<string>;
  preparationUpdates: { turns: Turn[]; blocks: Block[] };
}

export interface PendingSetupSync {
  needsWorkContext: boolean;
  needsWriteMode: boolean;
  workBinding: ThreadWorkBinding;
  workContextHash: string;
  aiWriteMode: Thread["aiWriteMode"];
  currentWork: RenderedWorkContext;
}

export interface ShownPathSetup {
  workBinding: ThreadWorkBinding | null;
  workContextHash: string | null;
  aiWriteMode: Thread["aiWriteMode"] | null;
}

export async function composeLivePromptBake(
  input: Pick<
    AssembleNextTurnContextInput,
    "thread" | "agentRevisions" | "workContext" | "currentWork" | "connections"
  >,
  agentContext: Awaited<ReturnType<typeof resolveAgentThreadTurnContext>>,
) {
  const thread = input.thread;
  const availableSkills = await resolveThreadModelAvailableSkills({
    thread,
    agentRevisions: input.agentRevisions,
  });
  const preloadedSkills = await resolveThreadPreloadedSkills({
    thread,
    agentRevisions: input.agentRevisions,
  });
  const namedSubagents = await resolveNamedSubagentListings({
    thread,
    agentRevisions: input.agentRevisions,
  });
  const renderedWorkContext =
    input.currentWork ?? (await input.workContext.renderForThread(thread.id as ThreadId));
  const { text: workContext, current } = renderedWorkContext;
  const { connectionGrant } = agentContext;
  const connections: ConnectionBake =
    (connectionGrant.call || connectionGrant.describe) && input.connections
      ? await input.connections.bake(thread)
      : { bakedConnections: [], catalogue: null };
  const tools = connections.bakedConnections.length
    ? agentContext.tools
    : agentContext.tools.filter((tool) => tool.name !== "mcp_run");
  const composedSystemPrompt = assembleComposedSystemPrompt({
    basePrompt: agentContext.agentBody,
    appendPrompt: agentContext.appendPrompt,
    workContext,
    permissionGuidance: agentContext.permissionGuidance,
    availableSkills,
    preloadedSkills,
    namedSubagents,
    connectionCatalogue: connections.catalogue,
    deferredTools: agentContext.deferredTools,
    subagentGuidance: agentContext.subagentGuidance,
  });

  const workBinding: PromptBakeWorkBinding = {
    workId: current.execution.scope.workId,
    draftId: current.execution.draftId,
    aiWriteMode: thread.aiWriteMode,
    workContextHash: workContextHashOf(renderedWorkContext),
  };
  const content = {
    agent: agentContext.agent,
    workBinding,
    composedSystemPrompt,
    bakedSkillSlugs: availableSkills.map((skill) => skill.slug),
    bakedTools: tools as unknown as PromptBake["bakedTools"],
    bakedConnections: connections.bakedConnections,
    bakedToolAccess: {
      deferred: toolDefinitionHashes(agentContext.deferredTools),
      connectionGrant,
    },
  };
  const bakeContent = {
    ...content,
    contentHash: hashPromptBakeContent(content),
  };
  return { bakeContent, tools, availableSkills, namedSubagents, workContext, agentContext };
}

async function recordedConnectionCalls(
  connections: ConnectionsPort | undefined,
  threadId: string,
  held: HeldToolSurface,
  history: { turns: readonly Turn[]; blocks: readonly Block[] },
): Promise<Map<string, string[]>> {
  const unfinished = connections
    ? turnsWithUnfinishedConnectionCalls(history.turns, history.blocks)
    : [];
  const recorded = new Map<string, string[]>();
  if (!connections || unfinished.length === 0) return recorded;
  for (const { turnId, toolCallId, line } of await connections.recordedCalls(
    threadId,
    unfinished,
    held.connections,
  )) {
    const key = connectionCallKey(turnId, toolCallId);
    recorded.set(key, [...(recorded.get(key) ?? [connections.callsRan]), line]);
  }
  return recorded;
}

interface PreparedNextTurnContext extends Omit<AssembledNextTurnContext, "generateRequest"> {
  tools: Tool[];
  recordedCalls: ReadonlyMap<string, readonly string[]>;
  promptCacheKey: ThreadId;
  eventSink?: EventSink;
}

export function modelInfo(
  gateway: AssembleNextTurnContextInput["gateway"],
  id: string | undefined,
): ModelInfo | undefined {
  const modelId = id ?? gateway.getDefaultModel();
  return gateway.listModels().find((model) => model.id === modelId);
}

export async function threadModelId(
  input: Pick<
    AssembleNextTurnContextInput,
    "thread" | "agentRevisions" | "agentCatalog" | "gateway"
  >,
): Promise<string | undefined> {
  const binding = await followedThreadBinding(input);
  return binding.configuration.model ?? input.gateway.getDefaultModel();
}

export function lazyThreadModel(
  input: Parameters<typeof threadModelId>[0],
): () => Promise<ModelInfo | undefined> {
  let model: Promise<ModelInfo | undefined> | undefined;
  return () => (model ??= threadModelId(input).then((id) => modelInfo(input.gateway, id)));
}

export async function assembleNextTurnContext(
  input: AssembleNextTurnContextInput,
): Promise<AssembledNextTurnContext> {
  return renderPreparedTurnContext(await prepareNextTurnContext(input));
}

export async function prepareNextTurnContext(
  input: AssembleNextTurnContextInput,
): Promise<PreparedNextTurnContext> {
  let thread = input.thread;
  const agentContext =
    input.agentContext ??
    (await resolveAgentThreadTurnContext({
      thread,
      agentRevisions: input.agentRevisions,
      agentCatalog: input.agentCatalog,
      threads: input.threads,
      toolRegistry: input.toolRegistry,
      baseTools: input.baseTools,
    }));

  let tools = agentContext.tools;
  let systemPrompt: string;
  let bakedWorkBinding: PromptBakeWorkBinding | null | undefined;
  let activeBake: PromptBake | null = null;
  let pendingBake: AssembledNextTurnContext["pendingBake"];
  let held: HeldToolSurface;
  let pendingToolUpdate: PendingToolUpdate | undefined;
  const baked = thread.initialPromptBakeId != null;

  if (isThreadPromptFrozen(thread)) {
    const bakeId = bakeIdInEffect(thread, input.turns);
    const bake = bakeId ? await input.promptBakes.findById(bakeId) : null;
    if (!bake) throw new Error(`Prompt bake not found: ${thread.initialPromptBakeId}`);
    if (input.allowPromptRebake && !sameAgent(bake.agent, agentContext.agent)) {
      const { bakeContent, tools: liveTools } = await composeLivePromptBake(input, agentContext);
      tools = liveTools;
      pendingBake = { kind: "swap", content: bakeContent };
      systemPrompt = bakeContent.composedSystemPrompt;
      bakedWorkBinding = bakeContent.workBinding;
      held = bakedToolSurface(bakeContent);
    } else {
      activeBake = bake;
      systemPrompt = bake.composedSystemPrompt;
      bakedWorkBinding = bake.workBinding;
      tools = declaredTools(bake);
      held = heldSurfaceAt(bake, input.turns);
      if (input.allowPromptRebake) {
        const { connectionGrant } = agentContext;
        const connections =
          (connectionGrant.call || connectionGrant.describe) && input.connections
            ? await input.connections.current(thread)
            : [];
        pendingToolUpdate = compareToolSurface({
          bakeId: bake.id,
          declared: tools,
          held,
          definitions: [
            ...agentContext.tools.filter(({ name }) => name !== "mcp_run" || connections.length),
            ...agentContext.deferredTools,
          ],
          connections,
          connectionGrant,
        });
      }
    }
  } else {
    const { bakeContent, tools: liveTools } = await composeLivePromptBake(input, agentContext);
    tools = liveTools;
    if (input.persistBake && input.bakeInitialPrompt) {
      const result = await input.bakeInitialPrompt(thread.id as ThreadId, bakeContent);
      thread = result.thread;
      if (!isThreadPromptFrozen(thread))
        throw new Error("Thread prompt freeze returned an unfrozen thread");
      systemPrompt = result.bake.composedSystemPrompt;
      bakedWorkBinding = result.bake.workBinding;
      held = bakedToolSurface(result.bake);
      tools = declaredTools(result.bake);
    } else {
      pendingBake = { kind: "initial", content: bakeContent };
      systemPrompt = bakeContent.composedSystemPrompt;
      bakedWorkBinding = bakeContent.workBinding;
      held = bakedToolSurface(bakeContent);
    }
  }

  const gatewayParams = agentContext.gatewayParams;
  const resolvedModel = modelInfo(input.gateway, gatewayParams.model);
  const promptHints = input.promptHintsFor(resolvedModel?.id);
  const livePaths = attachedSpacesInstruction(
    (await input.listSpaceMounts?.({ spaceId: thread.projectId, userId: thread.userId })) ?? [],
  );
  const rendered = renderPromptHints(withLivePaths(systemPrompt, livePaths), tools, promptHints);
  const activeHistory = projectActiveHistory(input.turns, input.blocks, thread, {
    startsNewEpoch: pendingBake !== undefined,
  });
  if (resolvedModel?.wire === "anthropic") {
    const beforeSwap = reasoningBeforeAgentSwap(input.turns, pendingBake?.kind === "swap");
    activeHistory.blocks = activeHistory.blocks.filter(
      (block) => block.blockType !== "reasoning" || !beforeSwap.has(block.turnId),
    );
  }
  const savedInclusions =
    (await input.mediaInclusions?.findForTurns(
      thread.id as ThreadId,
      input.turns.map((turn) => turn.id as TurnId),
    )) ?? [];
  const mediaProjection = await projectMediaBlocksForModel({
    thread,
    blocks: activeHistory.blocks,
    inclusions: new Map(
      savedInclusions.map(({ blockId, partIndex, included }) => [
        mediaUnitKey(blockId, partIndex),
        included,
      ]),
    ),
    model: resolvedModel ?? null,
    textBytes: () =>
      new TextEncoder().encode(
        `${rendered.systemPrompt}${JSON.stringify(rendered.tools)}${JSON.stringify(activeHistory.blocks)}`,
      ).byteLength,
    media: input.mediaResolver ?? unavailableMediaResolver,
    window: linkWindowAt(
      Date.now(),
      linkWindowSeconds(resolvedModel ?? null, thread.kind, input.mediaLinkWindowSeconds),
    ),
    mode: input.mediaProjectionMode,
    signal: input.signal,
  });
  const preparationUpdates =
    input.persistMediaProjection &&
    (mediaProjection.decisions.length > 0 || mediaProjection.breaks.length > 0)
      ? await input.persistMediaProjection({
          afterTurnId: (input.turns.at(-1)?.id as TurnId | undefined) ?? null,
          afterTurnPosition: input.turns.at(-1)?.position ?? null,
          mediaProjectionMode: input.mediaProjectionMode,
          decisions: mediaProjection.decisions,
          breaks: mediaProjection.breaks,
        })
      : { turns: [], blocks: [] };
  const imageTurnIds = new Set(preparationUpdates.turns.map((turn) => turn.id));
  const modelHistory = {
    turns: [...activeHistory.turns, ...preparationUpdates.turns],
    blocks: [
      ...mediaProjection.blocks,
      ...preparationUpdates.blocks.filter((block) => imageTurnIds.has(block.turnId)),
    ],
  };
  const shownSetup = shownSetupOnPath(modelHistory.turns, activeBake, modelHistory.blocks);
  const pendingSetupSync =
    input.syncSetup && input.currentWork && activeBake && !pendingBake
      ? buildPendingSetupSync(shownSetup, thread, input.currentWork)
      : undefined;
  const refreshedWorkBinding = input.currentWork
    ? {
        workId: input.currentWork.current.execution.scope.workId,
        draftId: input.currentWork.current.execution.draftId,
      }
    : (shownSetup.workBinding ?? undefined);
  const cacheKeyOwner = await findCutoffOwnerThreadId(
    thread,
    async (turnId) => input.turns.find((turn) => turn.id === turnId) ?? null,
  );

  const compactionTrigger = resolvedModel
    ? resolveCompactionTrigger({
        contextWindow: resolvedModel.contextWindow,
        maxOutputTokens: resolvedModel.maxOutputTokens,
        policy: input.compactionPolicyFor(resolvedModel.id),
      })
    : null;
  return {
    thread,
    agentSlug: agentContext.agentSlug,
    ...rendered,
    declaredTools: tools,
    ...(livePaths ? { livePaths } : {}),
    workBinding: workBindingForRequest(thread, bakedWorkBinding, refreshedWorkBinding),
    recordedCalls: await recordedConnectionCalls(input.connections, thread.id, held, modelHistory),
    promptCacheKey: cacheKeyOwner,
    eventSink: input.eventSink,
    agentContext,
    gatewayParams,
    resolvedModel: resolvedModel ?? null,
    promptHints,
    baked,
    held,
    pendingToolUpdate,
    pendingSetupSync,
    compactionTrigger,
    ...(pendingBake ? { pendingBake: { ...pendingBake, refreshedWorkBinding } } : {}),
    activeHistory: modelHistory,
    creditedBlockIds: activeHistory.creditedBlockIds,
    preparationUpdates,
  };
}

function withLivePaths(prompt: string, paths?: string): string {
  return paths ? `${prompt}\n\n${paths}` : prompt;
}

function toToolWorkBinding(
  binding: ThreadWorkBinding | null | undefined,
): ThreadWorkBinding | undefined {
  return binding ? { workId: binding.workId, draftId: binding.draftId } : undefined;
}

function workBindingForRequest(
  thread: Thread,
  baked: ThreadWorkBinding | null | undefined,
  refresh: ThreadWorkBinding | undefined,
): ThreadWorkBinding | undefined {
  return (
    toToolWorkBinding(refresh) ??
    toToolWorkBinding(baked) ??
    (thread.workId ? { workId: thread.workId, draftId: thread.draftId } : undefined)
  );
}

export function shownSetupOnPath(
  activeTurns: readonly Turn[],
  bake: Pick<PromptBake, "workBinding"> | null,
  blocks?: readonly Block[],
): ShownPathSetup {
  const shownTurnIds = blocks ? new Set(blocks.map((block) => block.turnId)) : null;
  let latestWork: { binding: ThreadWorkBinding; workContextHash?: string } | undefined;
  let latestMode: Thread["aiWriteMode"] | undefined;
  for (let i = activeTurns.length - 1; i >= 0; i -= 1) {
    const turn = activeTurns[i];
    if (!turn) continue;
    if (turn.status === "complete" && turn.promptBakeId) break;
    if (turn.status !== "complete") continue;
    if (!latestWork && (!shownTurnIds || shownTurnIds.has(turn.id))) {
      const parsed = WorkUpdateMetadataCodec.safeParse(turn.metadata);
      if (parsed.success) {
        latestWork = {
          binding: parsed.data.binding,
          workContextHash: parsed.data.workContextHash,
        };
      }
    }
    if (!latestMode) {
      const parsed = WriteModeSwitchMetadataCodec.safeParse(turn.metadata);
      if (parsed.success) latestMode = parsed.data.mode;
    }
    if (latestWork && latestMode) break;
  }
  const baked = bake?.workBinding ?? null;
  return {
    workBinding:
      latestWork?.binding ?? (baked ? { workId: baked.workId, draftId: baked.draftId } : null),
    workContextHash: latestWork
      ? (latestWork.workContextHash ?? null)
      : (baked?.workContextHash ?? null),
    aiWriteMode: latestMode ?? baked?.aiWriteMode ?? null,
  };
}

function buildPendingSetupSync(
  shown: ShownPathSetup,
  thread: Pick<Thread, "aiWriteMode">,
  currentWork: RenderedWorkContext,
): PendingSetupSync | undefined {
  const workBinding: ThreadWorkBinding = {
    workId: currentWork.current.execution.scope.workId,
    draftId: currentWork.current.execution.draftId,
  };
  const workContextHash = workContextHashOf(currentWork);
  const aiWriteMode = thread.aiWriteMode;
  const bindingMatches =
    shown.workBinding !== null &&
    shown.workBinding.workId === workBinding.workId &&
    shown.workBinding.draftId === workBinding.draftId;
  const needsWorkContext =
    shown.workContextHash !== null
      ? !bindingMatches || shown.workContextHash !== workContextHash
      : shown.workBinding !== null && !bindingMatches;
  const needsWriteMode = shown.aiWriteMode !== null && shown.aiWriteMode !== aiWriteMode;
  if (!needsWorkContext && !needsWriteMode) return undefined;
  return {
    needsWorkContext,
    needsWriteMode,
    workBinding,
    workContextHash,
    aiWriteMode,
    currentWork,
  };
}

export function renderPreparedTurnContext(
  prepared: PreparedNextTurnContext,
): AssembledNextTurnContext {
  const { recordedCalls, promptCacheKey, eventSink, tools, ...context } = prepared;
  const built = buildContext({
    thread: context.thread,
    ...context.activeHistory,
    systemPrompt: context.systemPrompt,
    tools,
    recordedCalls,
    eventSink,
  });
  return {
    ...context,
    generateRequest: {
      messages: built.messages,
      tools: built.tools,
      promptCacheKey,
      promptCacheRetention: promptCacheRetentionFor(context.thread.kind),
      ...context.gatewayParams,
    },
  };
}

export async function persistPreparedPromptBake(
  assembled: AssembledNextTurnContext,
  bakeInitialPrompt: NonNullable<AssembleNextTurnContextInput["bakeInitialPrompt"]>,
): Promise<void> {
  const pendingBake = assembled.pendingBake;
  if (pendingBake?.kind !== "initial") return;

  const result = await bakeInitialPrompt(assembled.thread.id as ThreadId, pendingBake.content);
  assembled.thread = result.thread;
  assembled.baked = true;
  assembled.pendingBake = undefined;
  applyPersistedBake(assembled, result.bake, pendingBake.refreshedWorkBinding);
}

export function applyPersistedBake(
  assembled: AssembledNextTurnContext,
  bake: PromptBake,
  refreshedWorkBinding?: ThreadWorkBinding,
): void {
  assembled.declaredTools = declaredTools(bake);
  const { systemPrompt, tools } = renderPromptHints(
    withLivePaths(bake.composedSystemPrompt, assembled.livePaths),
    assembled.declaredTools,
    assembled.promptHints,
  );
  assembled.systemPrompt = systemPrompt;
  assembled.workBinding = workBindingForRequest(
    assembled.thread,
    bake.workBinding,
    refreshedWorkBinding,
  );
  assembled.held = bakedToolSurface(bake);
  assembled.generateRequest.tools = tools.length ? tools : undefined;

  const systemIndex = assembled.generateRequest.messages.findIndex(
    (message) => message.role === "system",
  );
  const systemMessage = assembled.generateRequest.messages[systemIndex];
  if (systemMessage?.role !== "system") throw new Error("Prepared request has no system prompt");
  assembled.generateRequest.messages[systemIndex] = {
    ...systemMessage,
    content: systemMessage.content.map((part) =>
      part.type === "text" ? { ...part, text: assembled.systemPrompt } : part,
    ),
  };
}

async function resolveNamedSubagentListings(input: {
  thread: Thread;
  agentRevisions: Pick<AgentRevisionStore, "readThreadBinding" | "readRevision">;
}): Promise<NamedSubagentListing[]> {
  const binding = await input.agentRevisions.readThreadBinding(input.thread.id);
  if (!binding) return [];
  const listings: NamedSubagentListing[] = [];
  for (const target of binding.configuration.namedTargets) {
    const revision = await input.agentRevisions.readRevision(target.definitionRevisionId);
    if (!revision || !listedForSpawn(revision.definition.metadata)) continue;
    const { metadata } = revision.definition;
    listings.push({
      slug: target.name,
      name: metadata.name ?? target.name,
      description: metadata.description ?? "",
      modelOptions: metadata.models?.flatMap((entry) => {
        if (entry.match === "glob") return [];
        const details = [
          entry.effort ? `effort: ${entry.effort}` : undefined,
          entry["no-fallback"] ? "on request only" : undefined,
        ].filter(Boolean);
        return [
          `- Model ${entry.model}${details.length ? ` (${details.join(", ")})` : ""}${entry.when ? `: ${entry.when.replace(/\s+/g, " ").trim()}` : ""}`,
        ];
      }),
    });
  }
  return listings;
}
