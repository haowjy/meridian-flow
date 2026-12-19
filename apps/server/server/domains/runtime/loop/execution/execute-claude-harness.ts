import type { ProjectId, ThreadId, TurnId, UserId } from "@meridian/contracts/runtime";
import type {
  Block,
  FinishReason,
  JsonObject,
  JsonValue,
  Thread,
  Turn,
} from "@meridian/contracts/threads";
import type { ContentPart, GenerateResult, StreamEvent } from "@meridian-flow/runtime/gateway";
import {
  type ClaudeRunOutcome,
  createClaudeHarnessRunner,
} from "@meridian-flow/runtime/harnesses/claude";
import { type CanonicalTurn, projectHistoryForRunner } from "@meridian-flow/runtime/history";
import type { RuntimeEvent, RuntimeEventSink } from "@meridian-flow/runtime/loop";
import { type Sandbox, SandboxEndedError } from "@meridian-flow/runtime/sandbox";
import { flowMcpResponseId, modelEditIds } from "../../../../shared/model-edit-ids.js";
import { emitEvent, unknownToEventPayload } from "../../../observability/index.js";
import type { ComputedModelCost } from "../../costing/pricing.js";
import type { CommandResolver } from "../../ports/command-resolver.js";
import type { ChatLease, SandboxHost } from "../../sandbox/sandbox-host.js";
import { formatFlowToolReceipt, toCanonicalTurns } from "../canonical-history.js";
import { resolvedEffort } from "../controls/thread-setup.js";
import { LostRunError } from "../delivery/runtime-delivery.js";
import type { OrchestratorDeps } from "../lifecycle/orchestrator.js";
import { abortTerminal, errorTerminal } from "../lifecycle/run-failure.js";
import {
  type EffectiveModelRoute,
  type ResolveClaudeModelEndpoint,
  readClaudeSessionStart,
  resolveEffectiveModelRoute,
  runnerStartFor,
} from "../lifecycle/runner-selection.js";
import {
  createPrefixCacheStateService,
  type PrefixCacheState,
  predictPrefixCacheStateBestEffort,
} from "../prefix-cache-state.js";
import { resolveThreadPreloadedSkills } from "../prompt/available-skills.js";
import { assembleComposedSystemPrompt } from "../prompt/composed-system-prompt.js";
import type { AssembledNextTurnContext } from "../prompt/turn-context-assembly.js";
import { systemUpdate } from "../system-update.js";
import { createDeltaJournal } from "./delta-journal.js";
import type { TerminalCause } from "./execution-finalizer.js";
import type { HostedHarnessExecuteInput } from "./hosted-harness.js";
import {
  persistModelResponse,
  persistToolResult,
  publishLeasePhase,
} from "./request-settlement.js";
import { mapStreamEvent } from "./streaming.js";

const DEFAULT_CLAUDE_TIMEOUT_SECONDS = 600;
const FLOW_MCP_PREFIX = "mcp__flow__";
const FLOW_MCP_TOOL_RESULT_META_KEY = "meridian.flow/toolResult";
const FLOW_SPACE_TOOLS_NOTE =
  "Space files are reachable only through the flow MCP tools; local filesystem tools don't see them.";

export interface ClaudeHarnessDeps {
  sandboxHost: SandboxHost;
  resolveModelEndpoint: ResolveClaudeModelEndpoint;
  mintMcpToken: (
    scope: {
      userId: UserId;
      projectId: ProjectId;
      threadId: ThreadId;
      turnId: TurnId;
      sessionStartTurnId: TurnId;
      workBinding?: import("@meridian/contracts/threads").ThreadWorkBinding;
    },
    ttlMs: number,
  ) => string;
  mcpUrl: string;
  commands: CommandResolver;
  binary?: string;
  timeoutSeconds?: number;
}

interface ClaudeAgentDelivery {
  appendSystemPrompt: string;
}

async function deliverAgentPromptForClaude(input: {
  thread: Thread;
  agentContext: AssembledNextTurnContext["agentContext"];
  agentRevisions: OrchestratorDeps["agentRevisions"];
}): Promise<ClaudeAgentDelivery> {
  const preloadedSkills = await resolveThreadPreloadedSkills({
    thread: input.thread,
    agentRevisions: input.agentRevisions,
  });
  const composed = assembleComposedSystemPrompt({
    basePrompt: input.agentContext.agentBody,
    appendPrompt: input.agentContext.appendPrompt,
    permissionGuidance: input.agentContext.permissionGuidance,
    preloadedSkills,
  });
  const appendSystemPrompt = [composed, FLOW_SPACE_TOOLS_NOTE]
    .filter((section): section is string => Boolean(section && section.trim().length > 0))
    .join("\n\n");
  return { appendSystemPrompt };
}

function claudePlanZeroCost(provider: string, model: string): ComputedModelCost {
  return {
    costUsd: "0.000000",
    millicredits: "0",
    priceSource: "unknown",
    pricingSnapshot: {
      billing: "claude_plan",
      provider,
      model,
    },
  };
}

const CLAUDE_CLI_CONFIG_DIR = "/cli-config";
const claudeSandboxSessions = new WeakMap<Sandbox, Set<string>>();

export async function hasClaudeSandboxSession(
  sandboxHost: SandboxHost,
  writerId: UserId,
  sessionId: string,
): Promise<boolean> {
  const sandbox = sandboxHost.peekSandbox(writerId);
  if (!sandbox || !claudeSandboxSessions.get(sandbox)?.has(sessionId)) return false;
  return (await sandbox.exitCode()) === null;
}

// mkdir instead of marker files: the chat's space/ is synced to the writer's Space by sandbox bash.
async function ensureClaudeSandboxDirs(
  lease: ChatLease,
  dirs: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  const quoted = dirs.map((dir) => `'${lease.resolveExecPath(dir).replace(/'/g, "'\\''")}'`);
  let exitCode = 1;
  let stderr = "";
  for await (const chunk of lease.sandbox.exec(
    { command: `mkdir -p -- ${quoted.join(" ")}`, timeoutSeconds: 15 },
    signal,
  )) {
    if (chunk.type === "stderr") stderr += chunk.data;
    else if (chunk.type === "exit") exitCode = chunk.code;
  }
  if (exitCode !== 0) {
    throw new Error(
      `Preparing Claude sandbox directories failed (exit ${exitCode}): ${stderr.trim()}`,
    );
  }
}

function recordClaudeSandboxSession(sandbox: Sandbox, sessionId: string): void {
  let sessions = claudeSandboxSessions.get(sandbox);
  if (!sessions) {
    sessions = new Set();
    claudeSandboxSessions.set(sandbox, sessions);
  }
  sessions.add(sessionId);
}

export async function executeClaudeHarness(
  {
    deps,
    input,
    thread,
    currentTurn: initialTurn,
    allTurns,
    preparedContext,
    inboxAckIds: initialInboxAckIds,
  }: HostedHarnessExecuteInput,
  claudeDeps: ClaudeHarnessDeps,
): Promise<Turn> {
  let currentTurn = initialTurn;
  const { prefixCacheStateFor } = createPrefixCacheStateService({ repos: deps.repos });

  async function closeRun(cause: TerminalCause): Promise<Turn> {
    const outcome = await deps.delivery.close({
      lease: input.lease,
      turnId: currentTurn.id,
      cause,
      localCancellation: () => (input.signal?.aborted ? abortTerminal(input.signal) : null),
    });
    if (outcome.kind === "continue") throw new Error("Terminal close cannot continue");
    currentTurn = outcome.completion.turn;
    return currentTurn;
  }

  const modelId =
    preparedContext.resolvedModel?.id ??
    preparedContext.gatewayParams.model ??
    deps.gateway.getDefaultModel();
  if (!modelId) {
    return closeRun(errorTerminal("No model is configured for this chat", "execution_error"));
  }

  const route = resolveEffectiveModelRoute({
    runner: "claude",
    model: preparedContext.resolvedModel,
    modelId,
    resolveClaudeModelEndpoint: claudeDeps.resolveModelEndpoint,
    userId: thread.userId,
    turnId: currentTurn.id,
  });
  const endpoint = route?.endpoint;
  if (!route || !endpoint) {
    throw new Error("Claude harness route could not be resolved");
  }
  const timeoutSeconds = claudeDeps.timeoutSeconds ?? DEFAULT_CLAUDE_TIMEOUT_SECONDS;

  const startDecision = await runnerStartFor(
    allTurns.filter((turn) => turn.id !== currentTurn.id),
    "claude",
    deps.repos,
  );
  const requestedResumeSessionId =
    startDecision.mode === "resume" ? startDecision.sessionId : undefined;

  const [agentDelivery, pendingProjection, existingTurnBlocks] = await Promise.all([
    deliverAgentPromptForClaude({
      thread,
      agentContext: preparedContext.agentContext,
      agentRevisions: deps.agentRevisions,
    }),
    initialInboxAckIds
      ? Promise.resolve(null)
      : deps.delivery.readPendingProjection(input.threadId),
    deps.repos.blocks.listByTurn(currentTurn.id),
  ]);

  const activeTurnsWithoutCurrent = preparedContext.activeHistory.turns.filter(
    (turn) => turn.id !== currentTurn.id,
  );
  let blockSeq = existingTurnBlocks.length;
  let pendingInboxAckIds = initialInboxAckIds ?? pendingProjection?.run?.messageIds ?? [];
  let responseCount = 0;

  const deltaJournal = createDeltaJournal({
    threadId: input.threadId,
    appendEvents: (threadId, events) => deps.eventWriter.appendEvents(threadId, events),
    eventSink: deps.eventSink,
    scope: "model_request",
  });

  const claudeAbort = new AbortController();
  const onParentAbort = () => claudeAbort.abort(input.signal?.reason);
  if (input.signal?.aborted) {
    claudeAbort.abort(input.signal.reason);
  } else {
    input.signal?.addEventListener("abort", onParentAbort, { once: true });
  }

  let lease: ChatLease | null = null;
  const runner = createClaudeHarnessRunner();

  async function acquireAndPrepareLease(): Promise<{
    lease: ChatLease;
    resumeSessionId: string | undefined;
    priorConversation: string | undefined;
    prompt: string;
    sessionStartTurnId: TurnId;
  }> {
    await publishLeasePhase(deps, input.lease, "waiting");
    const acquired = await claudeDeps.sandboxHost.openChat(
      thread.userId,
      input.threadId,
      input.signal,
    );
    try {
      const useResume = Boolean(
        requestedResumeSessionId &&
          claudeSandboxSessions.get(acquired.sandbox)?.has(requestedResumeSessionId),
      );
      const { priorConversation, prompt, firstPromptTurnId } = buildClaudePrompt({
        activeHistory: preparedContext.activeHistory,
        currentTurn,
        throughTurnId:
          useResume && startDecision.mode === "resume" ? startDecision.throughTurnId : undefined,
      });

      const sessionStartTurnId =
        (useResume &&
          startDecision.mode === "resume" &&
          readClaudeSessionStart(
            activeTurnsWithoutCurrent.find((turn) => turn.id === startDecision.throughTurnId),
          )) ||
        firstPromptTurnId;
      const replyBinding = currentTurn.workId
        ? { workId: currentTurn.workId, draftId: currentTurn.draftId }
        : undefined;
      const mcpToken = claudeDeps.mintMcpToken(
        {
          userId: thread.userId,
          projectId: thread.projectId as ProjectId,
          threadId: input.threadId,
          turnId: currentTurn.id,
          sessionStartTurnId,
          ...(replyBinding ? { workBinding: replyBinding } : {}),
        },
        timeoutSeconds * 1000 + 60_000,
      );
      const mcpConfig = {
        mcpServers: {
          flow: {
            type: "http",
            url: claudeDeps.mcpUrl,
            headers: { Authorization: `Bearer ${mcpToken}` },
          },
        },
      };
      const mcpConfigSandboxPath = `/workspaces/${input.threadId}/mcp-config.json`;
      const mountHomeSandbox = `/workspaces/${input.threadId}/home`;
      await Promise.all([
        acquired.sandbox.writeFile(
          mcpConfigSandboxPath,
          new TextEncoder().encode(JSON.stringify(mcpConfig)),
          input.signal,
        ),
        ensureClaudeSandboxDirs(
          acquired,
          [acquired.workspaceSandboxPath, mountHomeSandbox, CLAUDE_CLI_CONFIG_DIR],
          input.signal,
        ),
      ]);
      return {
        lease: acquired,
        resumeSessionId: useResume ? requestedResumeSessionId : undefined,
        priorConversation,
        prompt,
        sessionStartTurnId,
      };
    } catch (error) {
      if (error instanceof SandboxEndedError) await acquired.invalidate();
      await acquired.release();
      throw error;
    }
  }

  async function flushDeltaJournalForClose(): Promise<void> {
    deltaJournal.seal();
    await deltaJournal.flush();
  }

  try {
    let prepared = await acquireAndPrepareLease();
    lease = prepared.lease;

    deps.agentPresence?.requested(input.threadId, { agentName: thread.agentName });

    let outcome: ClaudeRunOutcome | undefined;

    for (let attempt = 0; attempt < 2; attempt++) {
      const inFlightTools = new Set<string>();
      const persistedToolCallIds = new Set<string>();
      const toolNameByCallId = new Map<string, string>();
      const bufferedToolEnds = new Map<string, Extract<RuntimeEvent, { type: "tool.end" }>>();
      const usedProjection = prepared.priorConversation !== undefined;

      const persistClaudeToolEnd = async (
        event: Extract<RuntimeEvent, { type: "tool.end" }>,
      ): Promise<void> => {
        await deltaJournal.flush();
        const rawMeta = event.meta?.[FLOW_MCP_TOOL_RESULT_META_KEY];
        const flowMeta = isRecord(rawMeta) ? rawMeta : undefined;
        const toolName = stripFlowMcpPrefix(event.name || toolNameByCallId.get(event.callId) || "");
        const isDocumentCommand = Boolean(
          deps.toolRegistry.getRegistration(toolName)?.documentCommand,
        );

        if (event.isError && !flowMeta && isDocumentCommand) {
          const key = {
            responseId: flowMcpResponseId(currentTurn.id),
            toolCallId: event.callId,
            threadId: input.threadId,
            accountId: thread.userId,
            projectId: thread.projectId,
          };
          const resolved = await claudeDeps.commands.resolveCommand(key);
          if (resolved.status !== "never") {
            const authoritative = resolved.result.toolResult;
            const persisted = await persistToolResult({
              deps,
              delivery: deps.delivery,
              lease: input.lease,
              threadId: input.threadId,
              turnId: currentTurn.id,
              sequence: blockSeq,
              blockId: modelEditIds(key).blockId,
              toolCallId: event.callId,
              content: authoritative.content,
              result: authoritative.result,
              isError: authoritative.isError,
              metadata: authoritative.metadata,
            });
            blockSeq = persisted.nextSequence;
            return;
          }
        }

        const persisted = await persistToolResult({
          deps,
          delivery: deps.delivery,
          lease: input.lease,
          threadId: input.threadId,
          turnId: currentTurn.id,
          sequence: blockSeq,
          ...(typeof flowMeta?.blockId === "string" ? { blockId: flowMeta.blockId } : {}),
          toolCallId: event.callId,
          content: [{ type: "text", text: event.summary ?? "" }],
          ...(flowMeta?.result !== undefined ? { result: flowMeta.result as JsonValue } : {}),
          isError: event.isError,
          ...(isRecord(flowMeta?.metadata) ? { metadata: flowMeta.metadata as JsonObject } : {}),
        });
        blockSeq = persisted.nextSequence;
      };

      const sink: RuntimeEventSink = {
        async emit(event) {
          switch (event.type) {
            case "phase":
              await publishLeasePhase(deps, input.lease, event.phase);
              return;
            case "stream": {
              const mapped = mapStreamEvent(normalizeStreamEvent(event.event));
              if (mapped) await deltaJournal.push(mapped);
              return;
            }
            case "tool.start": {
              const toolName = stripFlowMcpPrefix(event.name);
              toolNameByCallId.set(event.callId, toolName);
              inFlightTools.add(event.callId);
              await publishLeasePhase(deps, input.lease, "waiting");
              await deps.eventWriter.appendEvents(input.threadId, [
                { type: "tool.executing", toolCallId: event.callId, name: toolName },
              ]);
              return;
            }
            case "tool.end": {
              inFlightTools.delete(event.callId);
              if (inFlightTools.size === 0) {
                await publishLeasePhase(deps, input.lease, "generating");
              }
              if (persistedToolCallIds.has(event.callId)) {
                await persistClaudeToolEnd(event);
              } else {
                bufferedToolEnds.set(event.callId, event);
              }
              return;
            }
            case "response.completed": {
              await deltaJournal.flush();
              const normalizedResult = normalizeGenerateResult(event.response, route);
              const responseId = crypto.randomUUID();
              const computedCost = claudePlanZeroCost(
                normalizedResult.provider,
                normalizedResult.model,
              );

              let predictedCacheState: PrefixCacheState;
              if (responseCount > 0) {
                predictedCacheState = { state: "warm", reason: "reusable_prefix" };
              } else if (usedProjection) {
                predictedCacheState = { state: "cold", reason: "summary_transcript" };
              } else {
                predictedCacheState = await predictPrefixCacheStateBestEffort(
                  prefixCacheStateFor,
                  {
                    threadId: input.threadId,
                    model: {
                      id: route.model,
                      provider: route.provider,
                      promptCache: route.promptCache,
                    },
                    now: Date.now(),
                    knownLocalTurns: allTurns,
                  },
                  { eventSink: deps.eventSink, turnId: currentTurn.id },
                );
              }

              const requestParams: JsonObject = {
                modelId,
                wire: route.wire,
                effort: preparedContext.gatewayParams.reasoning ?? null,
                resolvedEffort: resolvedEffort(
                  preparedContext.resolvedModel ?? undefined,
                  preparedContext.gatewayParams.reasoning,
                ),
                mediaLinkWindowSeconds: null,
              };

              const persisted = await persistModelResponse({
                deps,
                runInput: input,
                currentTurn,
                result: normalizedResult,
                responseId,
                computedCost,
                requestMessageCount: activeTurnsWithoutCurrent.length + responseCount,
                requestParams,
                predictedCacheState,
                blockSeq,
                inboxAckIds: input.signal?.aborted ? [] : pendingInboxAckIds,
              });
              currentTurn = persisted.updatedTurn;
              blockSeq = persisted.nextBlockSeq;
              if (!input.signal?.aborted) pendingInboxAckIds = [];
              responseCount += 1;

              for (const call of persisted.toolCalls) {
                persistedToolCallIds.add(call.id);
                toolNameByCallId.set(call.id, call.name);
                const buffered = bufferedToolEnds.get(call.id);
                if (buffered) {
                  bufferedToolEnds.delete(call.id);
                  await persistClaudeToolEnd(buffered);
                }
              }
              return;
            }
            case "turn.completed":
            case "run.ended":
            case "run.suspended":
              return;
          }
        },
      };

      outcome = await runner.run({
        sandbox: prepared.lease.sandbox,
        turnId: currentTurn.id,
        prompt: prepared.prompt,
        cwd: prepared.lease.cwd,
        cliConfigDir: prepared.lease.resolveExecPath(CLAUDE_CLI_CONFIG_DIR),
        mountHomeDir: prepared.lease.resolveExecPath(`/workspaces/${input.threadId}/home`),
        mcpConfigPath: prepared.lease.resolveExecPath(
          `/workspaces/${input.threadId}/mcp-config.json`,
        ),
        tools: "",
        permissionMode: "dontAsk",
        allowedTools: ["mcp__flow__*"],
        appendSystemPrompt: agentDelivery.appendSystemPrompt,
        model: endpoint.wireModel,
        ...(preparedContext.gatewayParams.reasoning
          ? { effort: preparedContext.gatewayParams.reasoning }
          : {}),
        ...(prepared.resumeSessionId
          ? { resumeSessionId: prepared.resumeSessionId, forkSession: true }
          : {}),
        ...(prepared.priorConversation ? { priorConversation: prepared.priorConversation } : {}),
        env: endpoint.env,
        ...(claudeDeps.binary ? { binary: claudeDeps.binary } : {}),
        timeoutSeconds,
        events: sink,
        signal: claudeAbort.signal,
      });

      if (
        attempt === 0 &&
        outcome.status === "error" &&
        outcome.error?.code === "sandbox_ended" &&
        responseCount === 0 &&
        !input.signal?.aborted
      ) {
        await prepared.lease.invalidate();
        await prepared.lease.release();
        lease = null;
        prepared = await acquireAndPrepareLease();
        lease = prepared.lease;
        continue;
      }
      break;
    }

    await flushDeltaJournalForClose();

    if (input.signal?.aborted) {
      return await closeRun(abortTerminal(input.signal));
    }
    if (!outcome) {
      return await closeRun(errorTerminal("Claude runner ended without an outcome"));
    }
    if (outcome.status === "ok") {
      if (outcome.sessionId) recordClaudeSandboxSession(lease.sandbox, outcome.sessionId);
      const finishReason = parseFinishReason(outcome.finishReason);
      return await closeRun({
        kind: "success",
        finishReason,
        sessionStartTurnId: prepared.sessionStartTurnId,
        ...(outcome.externalSessionRef ? { externalSessionRef: outcome.externalSessionRef } : {}),
      });
    }
    if (outcome.status === "cancelled") {
      return await closeRun({ kind: "cancelled", reason: "cancelled" });
    }
    return await closeRun(
      errorTerminal(
        outcome.error?.message ?? "Claude runner failed",
        outcome.error?.code ?? "execution_error",
      ),
    );
  } catch (err) {
    if (err instanceof LostRunError) {
      return (await deps.repos.turns.findById(currentTurn.id)) ?? currentTurn;
    }
    await flushDeltaJournalForClose().catch(() => {});
    const owned = await deps.runClaim.readOwned(input.lease).catch(() => null);
    if (input.signal?.aborted || owned?.cancelRequested) {
      return await closeRun(abortTerminal(input.signal));
    }
    emitEvent(deps.eventSink, {
      level: "error",
      source: "runtime.orchestrator",
      name: "execution.failed",
      correlation: { threadId: input.threadId, turnId: currentTurn.id },
      payload: unknownToEventPayload(err),
    });
    return await closeRun(
      errorTerminal(err instanceof Error ? err.message : String(err), "execution_error"),
    );
  } finally {
    input.signal?.removeEventListener("abort", onParentAbort);
    await lease?.release();
  }
}

function buildClaudePrompt(input: {
  activeHistory: { turns: readonly Turn[]; blocks: readonly Block[] };
  currentTurn: Turn;
  throughTurnId?: string;
}): { priorConversation: string | undefined; prompt: string; firstPromptTurnId: TurnId } {
  const turns = input.activeHistory.turns.filter((turn) => turn.id !== input.currentTurn.id);

  if (input.throughTurnId) {
    const throughIndex = turns.findIndex((turn) => turn.id === input.throughTurnId);
    const promptTurns = throughIndex >= 0 ? turns.slice(throughIndex + 1) : turns;
    return {
      priorConversation: undefined,
      prompt: renderPromptTurns(promptTurns, input.activeHistory.blocks),
      firstPromptTurnId: promptTurns[0]?.id ?? input.currentTurn.id,
    };
  }

  let splitIndex = -1;
  if (input.currentTurn.reservedForUserTurnIds.length > 0) {
    const reserved = new Set(input.currentTurn.reservedForUserTurnIds);
    splitIndex = turns.findIndex((turn) => reserved.has(turn.id));
  }
  if (splitIndex < 0) {
    const lastCompletedAssistant = turns.findLastIndex(
      (turn) => turn.role === "assistant" && turn.status === "complete",
    );
    splitIndex = lastCompletedAssistant >= 0 ? lastCompletedAssistant + 1 : 0;
  }

  const priorTurns = turns.slice(0, splitIndex);
  const promptTurns = turns.slice(splitIndex);

  let priorConversation: string | undefined;
  if (priorTurns.length > 0) {
    const projected = projectHistoryForRunner(
      toCanonicalTurns(priorTurns, input.activeHistory.blocks),
      { kind: "external", harness: "claude" },
      { formatToolReceipt: formatFlowToolReceipt },
    );
    if (projected.kind === "external" && projected.text.trim().length > 0) {
      priorConversation = projected.text;
    }
  }

  return {
    priorConversation,
    prompt: renderPromptTurns(promptTurns, input.activeHistory.blocks),
    firstPromptTurnId: promptTurns[0]?.id ?? input.currentTurn.id,
  };
}

function renderPromptTurns(turns: readonly Turn[], blocks: readonly Block[]): string {
  const canonical = toCanonicalTurns(turns, blocks);
  const rendered = canonical
    .map((turn) => renderCanonicalPromptTurn(turn))
    .filter((text) => text.length > 0)
    .join("\n\n");
  return rendered || "Continue.";
}

function renderCanonicalPromptTurn(turn: CanonicalTurn): string {
  const body = turn.parts
    .map((part) => {
      switch (part.type) {
        case "text":
          return part.text;
        case "media":
          return part.filename
            ? `[media ${part.mediaType} ${part.filename}]`
            : `[media ${part.mediaType}]`;
        default:
          return "";
      }
    })
    .filter((text) => text.length > 0)
    .join("\n\n");
  if (!body) return "";
  return turn.role === "system" ? systemUpdate(body) : body;
}

function stripFlowMcpPrefix(name: string): string {
  return name.startsWith(FLOW_MCP_PREFIX) ? name.slice(FLOW_MCP_PREFIX.length) : name;
}

function normalizeStreamEvent(event: StreamEvent): StreamEvent {
  if (event.type !== "tool_call.delta") return event;
  return { ...event, name: stripFlowMcpPrefix(event.name) };
}

function normalizeGenerateResult(
  result: GenerateResult,
  route: EffectiveModelRoute,
): GenerateResult {
  const canonicalize = !result.model || result.model === route.endpoint?.wireModel;
  const content: ContentPart[] = result.content.map((part) =>
    part.type === "tool_use" ? { ...part, toolName: stripFlowMcpPrefix(part.toolName) } : part,
  );
  return {
    ...result,
    provider: canonicalize ? route.provider : result.provider,
    model: canonicalize ? route.model : result.model,
    content,
    toolCalls: result.toolCalls.map((call) => ({ ...call, name: stripFlowMcpPrefix(call.name) })),
  };
}

function parseFinishReason(value: string | null | undefined): FinishReason {
  switch (value) {
    case "end_turn":
    case "tool_use":
    case "max_tokens":
    case "stop_sequence":
    case "error":
      return value;
    default:
      return "end_turn";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
