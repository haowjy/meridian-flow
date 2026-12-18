import { sameAgent } from "@meridian/contracts/agents";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type {
  Block,
  PromptBake,
  Thread,
  ThreadWorkBinding,
  Turn,
} from "@meridian/contracts/threads";
import type { Gateway, GenerateRequest, ModelInfo, Tool } from "@meridian-flow/runtime/gateway";
import type { EventSink } from "../../../observability/index.js";
import {
  type AgentRevision,
  type AgentRevisionStore,
  type BoundAgentCatalog,
  listedForSpawn,
} from "../../../packages/index.js";
import type {
  PromptBakeContent,
  PromptBakeRepository,
  ThreadMediaInclusionRepository,
} from "../../../threads/index.js";
import {
  bakedToolSurface,
  bakeIdInEffect,
  chatWrite,
  declaredTools,
  findCutoffOwnerThreadId,
  type HeldToolSurface,
  hashPromptBakeContent,
  heldSurfaceAt,
  type MediaContextBreak,
  toolDefinitionHashes,
  WorkUpdateMetadataCodec,
} from "../../../threads/index.js";
import type { ConnectionBake, ConnectionsPort } from "../../ports/connections.js";
import { type MediaResolverPort, unavailableMediaResolver } from "../../ports/media-resolver.js";
import {
  followedThreadBinding,
  type ResolveAgentThreadTurnContextInput,
  resolveAgentThreadTurnContext,
} from "../../tools/agent-thread-context.js";
import {
  type CompactionPolicy,
  type CompactionTrigger,
  type ProjectedActiveHistory,
  projectActiveHistory,
  resolveCompactionTrigger,
} from "../compaction/index.js";
import { reasoningBeforeAgentSwap } from "../controls/thread-setup.js";
import { compareToolSurface, type PendingToolUpdate } from "../execution/tool-updates.js";
import { deriveTurnRoute, type ModelMaker, type TurnPayer } from "../lifecycle/runner-selection.js";
import { linkWindowSeconds, promptCacheRetentionFor } from "../prefix-cache-state.js";
import {
  type ChatSkillDeps,
  resolveThreadModelAvailableSkills,
  resolveThreadPreloadedSkills,
} from "./available-skills.js";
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
import type { PromptHintName } from "./prompt-hint-catalog.js";
import type { CurrentWorkBinding, WorkContextReader } from "./work-context.js";

export interface AssembleNextTurnContextInput {
  thread: Thread;
  turns: Turn[];
  blocks: Block[];
  agentRevisions: Pick<AgentRevisionStore, "readThreadBinding" | "readSource" | "readRevision">;
  agentCatalog: ResolveAgentThreadTurnContextInput["agentCatalog"] & ChatSkillDeps["agentCatalog"];
  agentContext?: Awaited<ReturnType<typeof resolveAgentThreadTurnContext>>;
  threads: Parameters<typeof resolveAgentThreadTurnContext>[0]["threads"];
  toolRegistry: Parameters<typeof resolveAgentThreadTurnContext>[0]["toolRegistry"];
  gateway: Pick<Gateway, "getDefaultModel" | "listModels">;
  openrouterGateway?: Pick<Gateway, "listModels">;
  modelMaker?: ModelMaker;
  payer?: TurnPayer | null;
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
  workBinding?: ThreadWorkBinding;
  connections?: ConnectionsPort;
  eventSink?: EventSink;
}

export interface AssembledNextTurnContext {
  thread: Thread;
  workBinding?: ThreadWorkBinding;
  agentSlug: string | null;
  systemPrompt: string;
  declaredTools: Tool[];
  agentContext: NonNullable<AssembleNextTurnContextInput["agentContext"]>;
  gatewayParams: Pick<GenerateRequest, "model" | "reasoning">;
  resolvedModel: ModelInfo | null;
  promptHints: readonly PromptHintName[];
  baked: boolean;
  held: HeldToolSurface;
  pendingToolUpdate?: PendingToolUpdate;
  pendingWorkspaceUpdate?: { binding: ThreadWorkBinding };
  compactionTrigger: CompactionTrigger | null;
  pendingBake?: {
    kind: "initial" | "swap";
    content: PromptBakeContent;
  };
  generateRequest: Pick<
    GenerateRequest,
    "messages" | "tools" | "model" | "reasoning" | "promptCacheKey" | "promptCacheRetention"
  >;
  rebuildRequest: (next: {
    thread: Thread;
    systemPrompt: string;
    tools: Tool[];
  }) => AssembledNextTurnContext["generateRequest"];
  activeHistory: ProjectedActiveHistory;
  creditedBlockIds: ReadonlySet<string>;
  preparationUpdates: { turns: Turn[]; blocks: Block[] };
}

export async function composeLivePromptBake(
  input: Pick<
    AssembleNextTurnContextInput,
    "thread" | "agentRevisions" | "agentCatalog" | "workContext" | "connections" | "workBinding"
  >,
  agentContext: Awaited<ReturnType<typeof resolveAgentThreadTurnContext>>,
) {
  const thread = input.thread;
  const availableSkills = await resolveThreadModelAvailableSkills(input, thread);
  const preloadedSkills = await resolveThreadPreloadedSkills({
    thread,
    agentRevisions: input.agentRevisions,
  });
  const namedSubagents = await resolveNamedSubagentListings({
    thread,
    agentRevisions: input.agentRevisions,
  });
  const current = await input.workContext.readBinding(thread.id as ThreadId, input.workBinding);
  const { connectionGrant } = agentContext;
  const connections: ConnectionBake =
    (connectionGrant.call || connectionGrant.describe) && input.connections
      ? await input.connections.bake(thread)
      : { bakedConnections: [], catalogue: null };
  const tools = connections.bakedConnections.length
    ? agentContext.tools
    : agentContext.tools.filter((tool) => tool.name !== "mcp_run");
  const staticSystemPrompt = assembleComposedSystemPrompt({
    basePrompt: agentContext.agentBody,
    appendPrompt: agentContext.appendPrompt,
    permissionGuidance: agentContext.permissionGuidance,
    availableSkills,
    preloadedSkills,
    namedSubagents,
    deferredTools: agentContext.deferredTools,
    subagentGuidance: agentContext.subagentGuidance,
  });

  const content = {
    agent: agentContext.agent,
    workBinding: bindingFromCurrent(current),
    staticSystemPrompt,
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
  return { bakeContent, tools, availableSkills, namedSubagents, agentContext };
}

/**
 * The guide a connected-app chat gets from `space open`, composed from the chat's retained binding
 * like an in-app prompt. Its subagent list adds the Space's saved Agents after the binding's own
 * roster, because `spawn` falls back to them by slug and a No Agent binding has no roster.
 */
export async function composeConnectedAppGuide(input: {
  thread: Thread;
  agentRevisions: Pick<
    AgentRevisionStore,
    "readThreadBinding" | "readRevision" | "readSavedRevision" | "readSource"
  >;
  agentCatalog: Pick<BoundAgentCatalog, "followRemovedModel" | "list" | "modelSkills">;
  threads: ResolveAgentThreadTurnContextInput["threads"];
  toolRegistry: ResolveAgentThreadTurnContextInput["toolRegistry"];
  /** The tools the connected app lists, to tell the model where the chat's Agent differs. */
  connectedAppTools: ReadonlySet<string>;
}): Promise<string> {
  const { thread, connectedAppTools } = input;
  const [agent, roster, catalog, availableSkills, preloadedSkills] = await Promise.all([
    resolveAgentThreadTurnContext({ ...input, baseTools: undefined }),
    resolveNamedSubagentListings(input),
    input.agentCatalog.list(thread.userId, { projectId: thread.projectId }),
    resolveThreadModelAvailableSkills(input, thread),
    resolveThreadPreloadedSkills(input),
  ]);
  // Only tools the instructions name need a word: the rest never reach the client's model.
  const agentText = [
    agent.agentBody,
    agent.appendPrompt ?? "",
    ...preloadedSkills.map((skill) => skill.body),
  ].join("\n");
  const named = new Set(roster.map((listing) => listing.slug));
  const namedSubagents = agent.toolPolicy.has("spawn")
    ? [
        ...roster,
        ...(
          await Promise.all(
            catalog.agents.map(async (item) => {
              if (!item.selection || item.unavailableReasons.length > 0 || named.has(item.slug)) {
                return [];
              }
              const revision = await input.agentRevisions.readSavedRevision(
                thread.userId,
                thread.projectId,
                item.selection.definitionRevisionId,
              );
              const metadata = revision?.definition?.metadata;
              return metadata && listedForSpawn(metadata)
                ? [subagentListing(item.slug, metadata)]
                : [];
            }),
          )
        ).flat(),
      ]
    : undefined;
  return assembleComposedSystemPrompt({
    surface: "connectedApp",
    basePrompt: agent.agentBody,
    appendPrompt: agent.appendPrompt,
    permissionGuidance: agent.permissionGuidance,
    availableSkills,
    preloadedSkills,
    namedSubagents,
    ...(agent.agent
      ? {
          connectedAppAgent: {
            name: agent.agent.name,
            withheldTools: [...connectedAppTools].filter((tool) => !agent.toolPolicy.has(tool)),
            missingTools: [...agent.toolPolicy].filter(
              (tool) => !connectedAppTools.has(tool) && namesTool(agentText, tool),
            ),
          },
        }
      : {}),
  });
}

function namesTool(text: string, tool: string): boolean {
  return new RegExp(`(^|[^\\w])${tool}([^\\w]|$)`).test(text);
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

interface PreparedNextTurnContext
  extends Omit<AssembledNextTurnContext, "generateRequest" | "rebuildRequest"> {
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
  let staticSystemPrompt: string;
  let bakedWorkBinding: ThreadWorkBinding | null | undefined;
  let pendingBake: AssembledNextTurnContext["pendingBake"];
  let held: HeldToolSurface;
  let pendingToolUpdate: PendingToolUpdate | undefined;
  let liveWorkBinding: ThreadWorkBinding | undefined;
  const baked = thread.initialPromptBakeId != null;

  if (isThreadPromptFrozen(thread)) {
    const bakeId = bakeIdInEffect(thread, input.turns);
    const bake = bakeId ? await input.promptBakes.findById(bakeId) : null;
    if (!bake) throw new Error(`Prompt bake not found: ${thread.initialPromptBakeId}`);
    if (input.allowPromptRebake && !sameAgent(bake.agent, agentContext.agent)) {
      const { bakeContent, tools: liveTools } = await composeLivePromptBake(input, agentContext);
      tools = liveTools;
      pendingBake = { kind: "swap", content: bakeContent };
      staticSystemPrompt = bakeContent.staticSystemPrompt;
      bakedWorkBinding = bakeContent.workBinding;
      liveWorkBinding = bakeContent.workBinding ?? undefined;
      held = bakedToolSurface(bakeContent);
    } else {
      staticSystemPrompt = bake.staticSystemPrompt;
      bakedWorkBinding = bake.workBinding;
      tools = declaredTools(bake);
      held = heldSurfaceAt(bake, input.turns);
      const { connectionGrant } = agentContext;
      const [connections, currentWork] = await Promise.all([
        input.allowPromptRebake &&
        (connectionGrant.call || connectionGrant.describe) &&
        input.connections
          ? input.connections.current(thread)
          : Promise.resolve([]),
        input.workContext.readBinding(thread.id as ThreadId, input.workBinding),
      ]);
      liveWorkBinding = bindingFromCurrent(currentWork);
      if (input.allowPromptRebake) {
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
      staticSystemPrompt = result.bake.staticSystemPrompt;
      bakedWorkBinding = result.bake.workBinding;
      liveWorkBinding = result.bake.workBinding ?? undefined;
      held = bakedToolSurface(result.bake);
      tools = declaredTools(result.bake);
    } else {
      pendingBake = { kind: "initial", content: bakeContent };
      staticSystemPrompt = bakeContent.staticSystemPrompt;
      bakedWorkBinding = bakeContent.workBinding;
      liveWorkBinding = bakeContent.workBinding ?? undefined;
      held = bakedToolSurface(bakeContent);
    }
  }

  const gatewayParams = agentContext.gatewayParams;
  const resolvedModel = modelInfo(input.gateway, gatewayParams.model);
  const promptHints = input.promptHintsFor(resolvedModel?.id);
  const rendered = renderPromptHints(staticSystemPrompt, tools, promptHints);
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
  const mediaModel = mediaModelForTurn(input, resolvedModel, gatewayParams.model);
  const mediaProjection = await projectMediaBlocksForModel({
    thread,
    blocks: activeHistory.blocks,
    inclusions: new Map(
      savedInclusions.map(({ blockId, partIndex, included }) => [
        mediaUnitKey(blockId, partIndex),
        included,
      ]),
    ),
    model: mediaModel,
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
  const localTurns = input.turns.filter((turn) => turn.threadId === thread.id);
  const refreshedWorkBinding = latestShownWorkBinding(localTurns, modelHistory.blocks);
  const effectiveLiveWorkBinding =
    liveWorkBinding ?? (!refreshedWorkBinding ? (bakedWorkBinding ?? undefined) : undefined);
  const pendingWorkspaceUpdate =
    effectiveLiveWorkBinding &&
    (!refreshedWorkBinding || workspaceChanged(refreshedWorkBinding, effectiveLiveWorkBinding))
      ? { binding: effectiveLiveWorkBinding }
      : undefined;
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
    workBinding: workBindingForRequest(
      thread,
      bakedWorkBinding,
      refreshedWorkBinding,
      input.workBinding,
    ),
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
    pendingWorkspaceUpdate,
    compactionTrigger,
    ...(pendingBake ? { pendingBake } : {}),
    activeHistory: modelHistory,
    creditedBlockIds: activeHistory.creditedBlockIds,
    preparationUpdates,
  };
}

function mediaModelForTurn(
  input: Pick<AssembleNextTurnContextInput, "payer" | "openrouterGateway" | "modelMaker">,
  resolvedModel: ModelInfo | undefined,
  modelId: string | undefined,
): ModelInfo | null {
  const effectiveId = resolvedModel?.id ?? modelId;
  if (effectiveId && input.payer && input.openrouterGateway && input.modelMaker) {
    const route = deriveTurnRoute(input.payer, effectiveId, input.modelMaker);
    if (route.kind === "byo_api_key" && route.provider === "openrouter") {
      return (
        input.openrouterGateway.listModels().find((model) => model.id === effectiveId) ??
        resolvedModel ??
        null
      );
    }
  }
  return resolvedModel ?? null;
}

function bindingFromCurrent(current: CurrentWorkBinding): ThreadWorkBinding {
  const { execution, workspaceFingerprint } = current;
  return {
    workId: execution.scope.workId,
    draftId: execution.draftId,
    ...(workspaceFingerprint ? { workspaceFingerprint } : {}),
  };
}

function workspaceChanged(
  lastSeen: ThreadWorkBinding | null | undefined,
  current: ThreadWorkBinding,
): boolean {
  if (!lastSeen) return false;
  if (lastSeen.workspaceFingerprint && current.workspaceFingerprint) {
    return lastSeen.workspaceFingerprint !== current.workspaceFingerprint;
  }
  return lastSeen.workId !== current.workId || lastSeen.draftId !== current.draftId;
}

function toToolWorkBinding(
  binding: ThreadWorkBinding | null | undefined,
): ThreadWorkBinding | undefined {
  if (!binding) return undefined;
  return { workId: binding.workId, draftId: binding.draftId };
}

function workBindingForRequest(
  thread: Thread,
  baked: ThreadWorkBinding | null | undefined,
  refresh: ThreadWorkBinding | undefined,
  pinned: ThreadWorkBinding | undefined,
): ThreadWorkBinding | undefined {
  return (
    toToolWorkBinding(pinned) ??
    toToolWorkBinding(refresh) ??
    toToolWorkBinding(baked) ??
    (thread.workId ? { workId: thread.workId, ...chatWrite(thread) } : undefined)
  );
}

function latestShownWorkBinding(turns: readonly Turn[], blocks: readonly Block[]) {
  const shownTurnIds = new Set(blocks.map((block) => block.turnId));
  const compactionPosition = turns.reduce(
    (latest, turn) =>
      turn.role === "compaction" && turn.status === "complete"
        ? Math.max(latest, turn.position)
        : latest,
    -1,
  );
  let latest: { position: number; binding: ThreadWorkBinding } | undefined;
  for (const turn of turns) {
    if (turn.position <= (latest?.position ?? compactionPosition) || !shownTurnIds.has(turn.id))
      continue;
    const workUpdate = WorkUpdateMetadataCodec.safeParse(turn.metadata);
    if (workUpdate.success) latest = { position: turn.position, binding: workUpdate.data.binding };
  }
  return latest?.binding;
}

export function renderPreparedTurnContext(
  prepared: PreparedNextTurnContext,
): AssembledNextTurnContext {
  const { recordedCalls, promptCacheKey, eventSink, tools, ...context } = prepared;
  const rebuildRequest: AssembledNextTurnContext["rebuildRequest"] = (next) => {
    const built = buildContext({
      thread: next.thread,
      ...context.activeHistory,
      systemPrompt: next.systemPrompt,
      tools: next.tools,
      recordedCalls,
      eventSink,
    });
    return {
      messages: built.messages,
      tools: built.tools,
      promptCacheKey,
      promptCacheRetention: promptCacheRetentionFor(next.thread.kind),
      ...context.gatewayParams,
    };
  };
  return {
    ...context,
    rebuildRequest,
    generateRequest: rebuildRequest({
      thread: context.thread,
      systemPrompt: context.systemPrompt,
      tools,
    }),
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
  applyPersistedBake(assembled, result.bake);
}

export function applyPersistedBake(assembled: AssembledNextTurnContext, bake: PromptBake): void {
  assembled.declaredTools = declaredTools(bake);
  const { systemPrompt, tools } = renderPromptHints(
    bake.staticSystemPrompt,
    assembled.declaredTools,
    assembled.promptHints,
  );
  assembled.systemPrompt = systemPrompt;
  assembled.held = bakedToolSurface(bake);
  assembled.generateRequest = assembled.rebuildRequest({
    thread: assembled.thread,
    systemPrompt,
    tools,
  });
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
    if (revision && listedForSpawn(revision.definition.metadata)) {
      listings.push(subagentListing(target.name, revision.definition.metadata));
    }
  }
  return listings;
}

function subagentListing(
  slug: string,
  metadata: AgentRevision["definition"]["metadata"],
): NamedSubagentListing {
  return {
    slug,
    name: metadata.name ?? slug,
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
  };
}
