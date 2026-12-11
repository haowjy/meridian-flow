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
import {
  type RuntimeEvent,
  type RuntimeEventSink,
  resolveRunnerStart,
} from "@meridian-flow/runtime/loop";
import { SandboxEndedError } from "@meridian-flow/runtime/sandbox";
import { flowMcpResponseId, modelEditIds } from "../../../shared/model-edit-ids.js";
import { emitEvent, unknownToEventPayload } from "../../observability/index.js";
import {
  type CostMargin,
  computeModelCost,
  type ModelTokenRateSource,
} from "../costing/pricing.js";
import { creditsExhaustedError } from "../model-call.js";
import type { CommandResolver } from "../ports/command-resolver.js";
import type { SandboxHost, SandboxLease } from "../sandbox/sandbox-host.js";
import { formatInvokedSkills } from "./activated-skills.js";
import { resolveThreadPreloadedSkills } from "./available-skills.js";
import { formatFlowToolReceipt, toCanonicalTurns } from "./canonical-history.js";
import { LostRunError } from "./delivery/runtime-delivery.js";
import { createDeltaJournal } from "./delta-journal.js";
import type { TerminalCause } from "./execution-finalizer.js";
import type { OrchestratorDeps } from "./orchestrator.js";
import { createPrefixCacheStateService, type PrefixCacheState } from "./prefix-cache-state.js";
import {
  persistModelResponse,
  persistToolResult,
  publishLeasePhase,
} from "./request-settlement.js";
import { errorTerminal } from "./run-failure.js";
import type { RunLoopInput } from "./run-turn-port.js";
import {
  type EffectiveModelRoute,
  type ResolveClaudeModelEndpoint,
  resolveEffectiveModelRoute,
  sinceLastCompaction,
} from "./runner-selection.js";
import { mapStreamEvent } from "./streaming.js";
import { resolvedEffort } from "./thread-setup.js";
import type { AssembledNextTurnContext } from "./turn-context-assembly.js";

const DEFAULT_CLAUDE_TIMEOUT_SECONDS = 600;
const FLOW_MCP_PREFIX = "mcp__flow__";
const FLOW_MCP_TOOL_RESULT_META_KEY = "meridian.flow/toolResult";
const FLOW_SPACE_TOOLS_NOTE =
  "Space documents are accessed through the flow MCP tools (read, edit, write, move, delete, undo, ls, grep, work).\n" +
  "Use those tools rather than local filesystem commands to inspect or modify Space documents.";

export interface ClaudeHarnessDeps {
  sandboxHost: SandboxHost;
  resolveModelEndpoint: ResolveClaudeModelEndpoint;
  mintMcpToken: (
    scope: {
      userId: UserId;
      projectId: ProjectId;
      threadId: ThreadId;
      turnId: TurnId;
    },
    ttlMs: number,
  ) => string;
  mcpUrlFor: (projectId: ProjectId) => string;
  commands: CommandResolver;
  rateSource: ModelTokenRateSource;
  margin: CostMargin;
  binary?: string;
  timeoutSeconds?: number;
}

export interface ExecuteClaudeHarnessInput {
  deps: OrchestratorDeps;
  input: RunLoopInput;
  thread: Thread;
  currentTurn: Turn;
  allTurns: Turn[];
  preparedContext: AssembledNextTurnContext;
  inboxAckIds?: string[];
}

export async function executeClaudeHarness({
  deps,
  input,
  thread,
  currentTurn: initialTurn,
  allTurns,
  preparedContext,
  inboxAckIds: initialInboxAckIds,
}: ExecuteClaudeHarnessInput): Promise<Turn> {
  const claudeDeps = deps.claudeHarness;
  if (!claudeDeps) {
    throw new Error("Claude harness runner is not configured");
  }

  let currentTurn = initialTurn;
  const { prefixCacheStateFor } = createPrefixCacheStateService({ repos: deps.repos });
  const abortTerminal = (): TerminalCause =>
    input.signal?.reason === "shutdown"
      ? {
          kind: "failed",
          reason: "shutdown",
          error: "Runtime shut down before the response completed",
        }
      : { kind: "cancelled", reason: "cancelled" };

  async function closeRun(cause: TerminalCause): Promise<Turn> {
    const outcome = await deps.delivery.close({
      lease: input.lease,
      turnId: currentTurn.id,
      cause,
      localCancellation: () => (input.signal?.aborted ? abortTerminal() : null),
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

  const priorBranch = sinceLastCompaction(allTurns.filter((turn) => turn.id !== currentTurn.id));
  const lastRef = priorBranch.findLast((turn) => turn.externalSessionRef)?.externalSessionRef;
  const superseded = Boolean(lastRef && (await deps.repos.turns.hasSessionBeyond(lastRef)));
  const startDecision = resolveRunnerStart(priorBranch, "claude", {
    isSessionSuperseded: () => superseded,
  });
  const requestedResumeSessionId =
    startDecision.mode === "resume" ? startDecision.sessionId : undefined;

  const [workContextResult, preloadedSkills, pendingProjection, existingTurnBlocks] =
    await Promise.all([
      deps.workContext.renderForThread(input.threadId),
      resolveThreadPreloadedSkills({ thread, agentRevisions: deps.agentRevisions }),
      initialInboxAckIds
        ? Promise.resolve(null)
        : deps.delivery.readPendingProjection(input.threadId),
      deps.repos.blocks.listByTurn(currentTurn.id),
    ]);

  const appendSystemPrompt = [
    preparedContext.agentContext.agentBody,
    preparedContext.agentContext.appendPrompt,
    workContextResult.text,
    preparedContext.agentContext.permissionGuidance,
    preloadedSkills.length > 0 ? formatInvokedSkills(preloadedSkills) : undefined,
    preparedContext.livePaths,
    FLOW_SPACE_TOOLS_NOTE,
  ]
    .filter((section): section is string => Boolean(section && section.trim().length > 0))
    .join("\n\n");

  const activeTurnsWithoutCurrent = preparedContext.activeHistory.turns.filter(
    (turn) => turn.id !== currentTurn.id,
  );
  let blockSeq = existingTurnBlocks.length;
  let pendingInboxAckIds = initialInboxAckIds ?? pendingProjection?.run?.messageIds ?? [];
  let responseCount = 0;
  let creditsExhausted = false;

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

  let lease: SandboxLease | null = null;
  const runner = createClaudeHarnessRunner();

  async function acquireAndPrepareLease(): Promise<{
    lease: SandboxLease;
    resumeSessionId: string | undefined;
    priorConversation: string | undefined;
    prompt: string;
  }> {
    if (!claudeDeps) throw new Error("Claude harness runner is not configured");
    await publishLeasePhase(deps, input.lease, "waiting");
    const acquired = await claudeDeps.sandboxHost.acquire({
      destination: {
        writerId: thread.userId,
        projectId: thread.projectId as ProjectId,
        workBinding: preparedContext.workBinding,
      },
      chatId: input.threadId,
      resumeSessionId: requestedResumeSessionId,
      signal: input.signal,
    });
    try {
      const useResume = Boolean(
        requestedResumeSessionId && acquired.hasSession(requestedResumeSessionId),
      );
      const { priorConversation, prompt } = buildClaudePrompt({
        activeHistory: preparedContext.activeHistory,
        currentTurn,
        throughTurnId:
          useResume && startDecision.mode === "resume" ? startDecision.throughTurnId : undefined,
      });

      const mcpToken = claudeDeps.mintMcpToken(
        {
          userId: thread.userId,
          projectId: thread.projectId as ProjectId,
          threadId: input.threadId,
          turnId: currentTurn.id,
        },
        timeoutSeconds * 1000 + 60_000,
      );
      const mcpConfig = {
        mcpServers: {
          flow: {
            type: "http",
            url: claudeDeps.mcpUrlFor(thread.projectId as ProjectId),
            headers: { Authorization: `Bearer ${mcpToken}` },
          },
        },
      };
      await acquired.sandbox.writeFile(
        acquired.mcpConfigSandboxPath,
        new TextEncoder().encode(JSON.stringify(mcpConfig)),
        input.signal,
      );
      return {
        lease: acquired,
        resumeSessionId: useResume ? requestedResumeSessionId : undefined,
        priorConversation,
        prompt,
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

    if (!(await deps.billingUsage.canStartTurn(thread.userId))) {
      await flushDeltaJournalForClose();
      return await closeRun(errorTerminal(creditsExhaustedError()));
    }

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
              const computedCost = computeModelCost({
                provider: normalizedResult.provider,
                model: normalizedResult.model,
                usage: normalizedResult.usage,
                rateSource: claudeDeps.rateSource,
                margin: claudeDeps.margin,
              });
              await deps.billingUsage.debit(
                {
                  userId: thread.userId,
                  rootThreadId: thread.rootThreadId,
                  threadId: input.threadId,
                  turnId: currentTurn.id,
                  usageEventId: responseId,
                },
                computedCost.millicredits,
              );

              let predictedCacheState: PrefixCacheState;
              if (responseCount > 0) {
                predictedCacheState = { state: "warm", reason: "reusable_prefix" };
              } else if (usedProjection) {
                predictedCacheState = { state: "cold", reason: "summary_transcript" };
              } else {
                try {
                  predictedCacheState = await prefixCacheStateFor({
                    threadId: input.threadId,
                    model: {
                      id: route.model,
                      provider: route.provider,
                      promptCache: route.promptCache,
                    },
                    now: Date.now(),
                    knownLocalTurns: allTurns,
                  });
                } catch (cause) {
                  predictedCacheState = { state: "cold", reason: "facts_unavailable" };
                  emitEvent(deps.eventSink, {
                    level: "warn",
                    source: "runtime.orchestrator",
                    name: "prefix_cache_state.derive_failed",
                    correlation: { threadId: input.threadId, turnId: currentTurn.id },
                    payload: unknownToEventPayload(cause),
                  });
                }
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

              if (
                normalizedResult.finishReason === "tool_use" &&
                !(await deps.billingUsage.canStartTurn(thread.userId))
              ) {
                creditsExhausted = true;
                claudeAbort.abort("credits_exhausted");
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
        cwd: prepared.lease.paths.cwd,
        cliConfigDir: prepared.lease.paths.cliConfigDir,
        mountHomeDir: prepared.lease.paths.mountHomeDir,
        mcpConfigPath: prepared.lease.paths.mcpConfigPath,
        tools: "",
        permissionMode: "dontAsk",
        allowedTools: ["mcp__flow__*"],
        bare: endpoint.bare,
        appendSystemPrompt,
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
        !input.signal?.aborted &&
        !creditsExhausted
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
      return await closeRun(abortTerminal());
    }
    if (creditsExhausted) {
      return await closeRun(errorTerminal(creditsExhaustedError()));
    }
    if (!outcome) {
      return await closeRun(errorTerminal("Claude runner ended without an outcome"));
    }
    if (outcome.status === "ok") {
      if (outcome.sessionId) lease.recordSession(outcome.sessionId);
      const finishReason = parseFinishReason(outcome.finishReason);
      return await closeRun({
        kind: "success",
        finishReason,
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
      return await closeRun(abortTerminal());
    }
    if (creditsExhausted) {
      return await closeRun(errorTerminal(creditsExhaustedError()));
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
}): { priorConversation: string | undefined; prompt: string } {
  const turns = input.activeHistory.turns.filter((turn) => turn.id !== input.currentTurn.id);

  if (input.throughTurnId) {
    const throughIndex = turns.findIndex((turn) => turn.id === input.throughTurnId);
    const promptTurns = throughIndex >= 0 ? turns.slice(throughIndex + 1) : turns;
    return {
      priorConversation: undefined,
      prompt: renderPromptTurns(promptTurns, input.activeHistory.blocks),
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
  return turn.parts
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
