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
import type { EventSink } from "../../observability/index.js";
import { type AgentRevisionStore, listedForSpawn } from "../../packages/index.js";
import type {
  PromptBakeContent,
  PromptBakeRepository,
  ThreadMediaInclusionRepository,
} from "../../threads/index.js";
import {
  bakedToolSurface,
  bakeInEffect,
  declaredTools,
  findCutoffOwnerThreadId,
  type HeldToolSurface,
  hashPromptBakeContent,
  heldSurfaceAt,
  type MediaContextBreak,
  toolDefinitionHashes,
  WorkUpdateMetadataCodec,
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
  splitComposedSystemPrompt,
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
import type { WorkContextReader } from "./work-context.js";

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
  mediaInclusions?: Pick<ThreadMediaInclusionRepository, "findByThread">;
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
  staticSystemPrompt?: string;
  dynamicPrompt?: string;
  livePaths?: string;
  declaredTools: Tool[];
  agentContext: NonNullable<AssembleNextTurnContextInput["agentContext"]>;
  gatewayParams: Pick<GenerateRequest, "model" | "reasoning">;
  resolvedModel: ModelInfo | null;
  promptHints: readonly PromptHintName[];
  baked: boolean;
  held: HeldToolSurface;
  pendingToolUpdate?: PendingToolUpdate;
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

export async function composeLivePromptBake(
  input: Pick<
    AssembleNextTurnContextInput,
    "thread" | "agentRevisions" | "workContext" | "connections"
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
  const { text: workContext, current } = await input.workContext.renderForThread(
    thread.id as ThreadId,
  );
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

  const content = {
    agent: agentContext.agent,
    workBinding: { workId: current.execution.scope.workId, draftId: current.execution.draftId },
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
  let bakedWorkBinding: ThreadWorkBinding | null | undefined;
  let pendingBake: AssembledNextTurnContext["pendingBake"];
  let held: HeldToolSurface;
  let pendingToolUpdate: PendingToolUpdate | undefined;
  const baked = thread.initialPromptBakeId != null;

  if (isThreadPromptFrozen(thread)) {
    const bake = await bakeInEffect(
      {
        threads: { findByIdIncludingDeleted: async () => ({ ...thread, project: null }) },
        turns: { listByThread: async () => input.turns },
        promptBakes: input.promptBakes,
      },
      thread,
      input.turns,
    );
    if (!bake) throw new Error(`Prompt bake not found: ${thread.initialPromptBakeId}`);
    if (input.allowPromptRebake && !sameAgent(bake.agent, agentContext.agent)) {
      const { bakeContent, tools: liveTools } = await composeLivePromptBake(input, agentContext);
      tools = liveTools;
      pendingBake = { kind: "swap", content: bakeContent };
      systemPrompt = bakeContent.composedSystemPrompt;
      bakedWorkBinding = bakeContent.workBinding;
      held = bakedToolSurface(bakeContent);
    } else {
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
  const rendered = renderSystemParts(systemPrompt, tools, promptHints);
  const activeHistory = projectActiveHistory(input.turns, input.blocks, thread, {
    startsNewEpoch: pendingBake !== undefined,
  });
  if (resolvedModel?.wire === "anthropic") {
    const beforeSwap = reasoningBeforeAgentSwap(input.turns, pendingBake?.kind === "swap");
    activeHistory.blocks = activeHistory.blocks.filter(
      (block) => block.blockType !== "reasoning" || !beforeSwap.has(block.turnId),
    );
  }
  const savedInclusions = (await input.mediaInclusions?.findByThread(thread.id as ThreadId)) ?? [];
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
  const localTurns = input.turns.filter((turn) => turn.threadId === thread.id);
  const refreshedWorkBinding = latestShownWorkBinding(localTurns, modelHistory.blocks);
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
    compactionTrigger,
    ...(pendingBake ? { pendingBake: { ...pendingBake, refreshedWorkBinding } } : {}),
    activeHistory: modelHistory,
    creditedBlockIds: activeHistory.creditedBlockIds,
    preparationUpdates,
  };
}

function renderSystemParts(
  composedSystemPrompt: string,
  tools: Tool[],
  promptHints: readonly PromptHintName[],
): { systemPrompt: string; staticSystemPrompt: string; dynamicPrompt?: string; tools: Tool[] } {
  const { staticPrompt, dynamicPrompt } = splitComposedSystemPrompt(composedSystemPrompt);
  const rendered = renderPromptHints(staticPrompt, tools, promptHints);
  return {
    systemPrompt: dynamicPrompt
      ? `${rendered.systemPrompt}\n\n${dynamicPrompt}`
      : rendered.systemPrompt,
    staticSystemPrompt: rendered.systemPrompt,
    ...(dynamicPrompt ? { dynamicPrompt } : {}),
    tools: rendered.tools,
  };
}

function workBindingForRequest(
  thread: Thread,
  baked: ThreadWorkBinding | null | undefined,
  refresh: ThreadWorkBinding | undefined,
): ThreadWorkBinding | undefined {
  return (
    refresh ??
    baked ??
    (thread.workId ? { workId: thread.workId, draftId: thread.draftId } : undefined)
  );
}

function latestShownWorkBinding(turns: readonly Turn[], blocks: readonly Block[]) {
  const shownTurnIds = new Set(blocks.map((block) => block.turnId));
  const bakePosition = turns.reduce(
    (latest, turn) =>
      turn.promptBakeId && turn.status === "complete" ? Math.max(latest, turn.position) : latest,
    -1,
  );
  let latest: { position: number; binding: ThreadWorkBinding } | undefined;
  for (const turn of turns) {
    if (turn.position <= (latest?.position ?? bakePosition) || !shownTurnIds.has(turn.id)) continue;
    const parsed = WorkUpdateMetadataCodec.safeParse(turn.metadata);
    if (parsed.success) latest = { position: turn.position, binding: parsed.data.binding };
  }
  return latest?.binding;
}

export function renderPreparedTurnContext(
  prepared: PreparedNextTurnContext,
): AssembledNextTurnContext {
  const { recordedCalls, promptCacheKey, eventSink, tools, ...context } = prepared;
  const built = buildContext({
    thread: context.thread,
    ...context.activeHistory,
    systemPrompt: context.staticSystemPrompt ?? context.systemPrompt,
    dynamicPrompt: context.dynamicPrompt,
    livePaths: context.livePaths,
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
  const previousDynamicPrompt = assembled.dynamicPrompt;
  assembled.declaredTools = declaredTools(bake);
  const { systemPrompt, staticSystemPrompt, dynamicPrompt, tools } = renderSystemParts(
    bake.composedSystemPrompt,
    assembled.declaredTools,
    assembled.promptHints,
  );
  assembled.systemPrompt = systemPrompt;
  assembled.staticSystemPrompt = staticSystemPrompt;
  assembled.dynamicPrompt = dynamicPrompt;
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
      part.type === "text" ? { ...part, text: staticSystemPrompt } : part,
    ),
  };

  if (previousDynamicPrompt && dynamicPrompt && previousDynamicPrompt !== dynamicPrompt) {
    const firstUserIndex = assembled.generateRequest.messages.findIndex(
      (message) => message.role === "user",
    );
    const firstUser = assembled.generateRequest.messages[firstUserIndex];
    if (
      firstUser?.role === "user" &&
      firstUser.content[0]?.type === "text" &&
      firstUser.content[0].text === previousDynamicPrompt
    ) {
      assembled.generateRequest.messages[firstUserIndex] = {
        ...firstUser,
        content: [{ ...firstUser.content[0], text: dynamicPrompt }, ...firstUser.content.slice(1)],
      };
    }
  }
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
