import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { SavedExecutionReport } from "@meridian/contracts/spawn";
import { isTerminalTurnStatus } from "@meridian/contracts/threads";
import { type EventSink, emitEvent, unknownToEventPayload } from "../../observability/index.js";
import {
  type LiveEventWriter,
  loadLocalActivePath,
  type ThreadRepositories,
} from "../../threads/index.js";
import type { DeliveryRecovery } from "../loop/delivery/runtime-delivery.js";
import { finalizeExecution } from "../loop/execution/execution-finalizer.js";
import { finalizeOrphanedTurns } from "../loop/lifecycle/orphaned-placeholder.js";
import type { InboxReader, RunClaim } from "../loop/ports.js";
import type { ToolRegistry } from "../tools/types.js";
import type { ReportPublisher } from "./report-publisher.js";

export function createOrphanReportRepair(
  deps: {
    repos: ThreadRepositories;
    toolRegistry?: Pick<ToolRegistry, "getRegistration">;
    inbox: Pick<InboxReader, "selectPending">;
    eventWriter: LiveEventWriter;
    recoverCommands: Parameters<typeof finalizeExecution>[0]["recoverCommands"];
    authority: RunClaim;
    publisher: Pick<ReportPublisher, "publish">;
    eventSink: EventSink;
  } & Pick<DeliveryRecovery, "settleStaleExecution"> &
    Partial<Pick<DeliveryRecovery, "retireOrphanedReply" | "clearOrphanedTurn">>,
) {
  const { settleStaleExecution } = deps;
  let reportCursor: TurnId | undefined;
  let unsettledCursor: { threadId: ThreadId; position: number } | undefined;
  let placeholderCursor: TurnId | undefined;
  let leaseCursor: ThreadId | undefined;

  async function repairReport(childThreadId: ThreadId, executionTurnId: TurnId): Promise<void> {
    const reportsToPublish = new Map<TurnId, SavedExecutionReport>();
    await deps.authority.withExclusiveThread(childThreadId, async () => {
      await settleStaleExecution(childThreadId, async () => {
        const report = await deps.repos.executionReports.findByExecution(
          childThreadId,
          executionTurnId,
        );
        if (!report || report.outcome !== null) return;

        const orphanReports = await finalizeOrphanedTurns(deps, {
          threadId: childThreadId,
          roles: ["compaction"],
        });
        for (const report of orphanReports) reportsToPublish.set(report.executionTurnId, report);
        if (orphanReports.some((report) => report.executionTurnId === executionTurnId)) return;

        const childThread = await deps.repos.threads.findByIdIncludingDeleted(childThreadId);
        const activeTurns = childThread?.activeLeafTurnId
          ? await loadLocalActivePath(deps.repos.turns, childThread.activeLeafTurnId)
          : [];
        let turns = activeTurns;
        let terminal = turns.find((candidate) => candidate.id === executionTurnId);
        if (!terminal) {
          const direct = await deps.repos.turns.findById(executionTurnId);
          if (direct) {
            turns = direct.executionId
              ? await deps.repos.turns.listByExecution(childThreadId, direct.executionId)
              : [direct];
            terminal = turns.find((candidate) => candidate.id === executionTurnId) ?? direct;
          }
        }
        let leaf = terminal;
        while (leaf) {
          const next = turns.find((candidate) => candidate.prevTurnId === leaf?.id);
          if (!next) break;
          if (await deps.repos.executionReports.findByExecution(childThreadId, next.id)) break;
          leaf = next;
          if (next.role === "assistant" || next.role === "compaction") terminal = next;
        }
        if (
          !terminal ||
          (terminal.role !== "assistant" && terminal.role !== "compaction") ||
          isTerminalTurnStatus(terminal.status)
        )
          return;

        const completion = await finalizeExecution(deps, {
          threadId: childThreadId,
          turnId: terminal.id,
          cause: {
            kind: "failed",
            reason: "orphaned",
            error: "Child execution stopped before terminal completion",
          },
        });
        if (terminal.role === "assistant")
          await deps.retireOrphanedReply?.(childThreadId, terminal.id);
        else await deps.clearOrphanedTurn?.(childThreadId, terminal.id);
        if (completion.report)
          reportsToPublish.set(completion.report.executionTurnId, completion.report);
      });
    });
    for (const report of reportsToPublish.values())
      await deps.publisher.publish(report.childThreadId, report.executionTurnId);
  }

  async function repairTurns(candidate: { threadId: ThreadId }): Promise<void> {
    const reports = await deps.authority.withExclusiveThread(candidate.threadId, () =>
      settleStaleExecution(candidate.threadId, () =>
        finalizeOrphanedTurns(
          {
            ...deps,
            withExclusiveExternalTurn: deps.authority.withExclusiveExternalTurn,
          },
          { threadId: candidate.threadId },
        ),
      ),
    );
    for (const report of reports ?? [])
      await deps.publisher.publish(report.childThreadId, report.executionTurnId);
  }

  async function repairExpired(threadId: ThreadId): Promise<void> {
    await deps.authority.withExclusiveThread(threadId, () => settleStaleExecution(threadId));
  }

  async function sweep(limit: number): Promise<number> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Repair limit must be positive");

    let unsettled = await deps.repos.turns.listUnsettledPrimaryTurns(limit, unsettledCursor);
    if (unsettled.length === 0 && unsettledCursor) {
      unsettledCursor = undefined;
      unsettled = await deps.repos.turns.listUnsettledPrimaryTurns(limit);
    }
    for (const candidate of unsettled) {
      unsettledCursor = { threadId: candidate.threadId, position: candidate.position };
      try {
        await repairTurns({ threadId: candidate.threadId });
      } catch (error) {
        emitEvent(deps.eventSink, {
          level: "warn",
          source: "runtime.report-repair",
          name: "turn.failed",
          correlation: { threadId: candidate.threadId, turnId: candidate.id },
          payload: unknownToEventPayload(error),
        });
      }
    }

    let placeholders = await deps.repos.turns.listPendingPlaceholders(limit, placeholderCursor);
    if (placeholders.length === 0 && placeholderCursor) {
      placeholderCursor = undefined;
      placeholders = await deps.repos.turns.listPendingPlaceholders(limit);
    }
    for (const candidate of placeholders) {
      placeholderCursor = candidate.id;
      try {
        await repairTurns({ threadId: candidate.threadId });
      } catch (error) {
        emitEvent(deps.eventSink, {
          level: "warn",
          source: "runtime.report-repair",
          name: "placeholder.failed",
          correlation: { threadId: candidate.threadId, turnId: candidate.id },
          payload: unknownToEventPayload(error),
        });
      }
    }

    let expired = await deps.authority.listExpiredExecutions(limit, leaseCursor);
    if (expired.length === 0 && leaseCursor) {
      leaseCursor = undefined;
      expired = await deps.authority.listExpiredExecutions(limit);
    }
    for (const threadId of expired) {
      leaseCursor = threadId;
      try {
        await repairExpired(threadId);
      } catch (error) {
        emitEvent(deps.eventSink, {
          level: "warn",
          source: "runtime.report-repair",
          name: "lease.failed",
          correlation: { threadId },
          payload: unknownToEventPayload(error),
        });
      }
    }

    let reports = await deps.repos.executionReports.listUnfinalized(limit, reportCursor);
    if (reports.length === 0 && reportCursor) {
      reportCursor = undefined;
      reports = await deps.repos.executionReports.listUnfinalized(limit);
    }
    for (const candidate of reports) {
      reportCursor = candidate.executionTurnId;
      try {
        await repairReport(candidate.childThreadId, candidate.executionTurnId);
      } catch (error) {
        emitEvent(deps.eventSink, {
          level: "warn",
          source: "runtime.report-repair",
          name: "repair.failed",
          correlation: { threadId: candidate.childThreadId, turnId: candidate.executionTurnId },
          payload: unknownToEventPayload(error),
        });
      }
    }
    return unsettled.length + placeholders.length + expired.length + reports.length;
  }

  return { sweep };
}
