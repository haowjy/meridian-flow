import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { SavedExecutionReport } from "@meridian/contracts/spawn";
import { isPendingPlaceholder, isTerminalTurnStatus, type Turn } from "@meridian/contracts/threads";
import { finalizeExecution } from "../execution/execution-finalizer.js";
import type { RunClaim } from "../ports.js";

type OrphanRepairDeps = Parameters<typeof finalizeExecution>[0] & {
  publishStatus?(threadId: ThreadId): Promise<void>;
  retireOrphanedReply?(threadId: ThreadId, turnId: Turn["id"]): Promise<void>;
  clearOrphanedTurn?(threadId: ThreadId, turnId: Turn["id"]): Promise<void>;
  withExclusiveExternalTurn?: RunClaim["withExclusiveExternalTurn"];
};

const isExecutionTurn = (turn: Turn) => turn.role === "assistant" || turn.role === "compaction";

export type OrphanRepairScope = "sweep" | "claimed";

export async function finalizeOrphanedTurns(
  deps: OrphanRepairDeps,
  input: { threadId: ThreadId; roles?: readonly Turn["role"][]; scope?: OrphanRepairScope },
): Promise<SavedExecutionReport[]> {
  const reports: SavedExecutionReport[] = [];
  const unsettled = await deps.repos.turns.listUnsettledForThread(input.threadId);
  const thread = await deps.repos.threads.findByIdIncludingDeleted(input.threadId);
  for (const turn of unsettled) {
    if (input.roles && !input.roles.includes(turn.role)) continue;
    if (isTerminalTurnStatus(turn.status)) continue;
    if (turn.role === "compaction" && turn.status === "pending" && turn.executionId === null)
      continue;
    const sweeps =
      isPendingPlaceholder(turn) || (turn.role === "assistant" && thread?.kind !== "subagent");
    if (!sweeps && (input.scope !== "claimed" || !isExecutionTurn(turn))) continue;
    const compaction = turn.role === "compaction";
    const finalizeOne = async () => {
      const completion = await finalizeExecution(deps, {
        threadId: input.threadId,
        turnId: turn.id,
        ...(compaction ? { reportContent: "empty" as const } : {}),
        cause: {
          kind: "failed",
          reason: "orphaned",
          error: sweeps
            ? "Run stopped before terminal completion"
            : "Child execution stopped before terminal completion",
        },
      });
      if (compaction) await deps.clearOrphanedTurn?.(input.threadId, turn.id);
      else await deps.retireOrphanedReply?.(input.threadId, turn.id);
      if (completion.report) reports.push(completion.report);
    };
    // External MCP calls hold a per-turn session lock rather than the chat's run claim.
    if (turn.runnerKind === "mcp") {
      await deps.withExclusiveExternalTurn?.(turn.id as TurnId, finalizeOne);
    } else {
      await finalizeOne();
    }
  }
  return reports;
}
