import type { ThreadId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { processDetachedWork } from "../../../../shared/detached-work.js";
import { createQuietDrizzleJournalWriter } from "../../../../test-support/journal-writer.js";
import { createDrizzleRepositoriesForTest } from "../../../../test-support/thread-repositories.js";
import { createDrizzleRuntimeDelivery } from "../../adapters/drizzle/runtime-delivery.js";
import { createDrizzleRunClaim } from "../../adapters/drizzle-run-claim.js";
import { createOrphanReportRepair } from "../../spawn/orphan-report-repair.js";
import { createTestNoticePort } from "./runtime-fixtures.js";
export function createTestDrizzleDelivery(
  db: Database,
  overrides: Partial<Parameters<typeof createDrizzleRuntimeDelivery>[1]> = {},
) {
  return createDrizzleRuntimeDelivery(db, {
    backgroundTasks: processDetachedWork,
    workContext: {
      async readBinding() {
        throw new Error("No Work context configured");
      },
      async renderWorkspace() {
        throw new Error("No Work context configured");
      },
    },
    repos: createDrizzleRepositoriesForTest(db),
    eventWriter: createQuietDrizzleJournalWriter(db),
    notices: createTestNoticePort(),
    runClaim: createDrizzleRunClaim(db),
    runStarter: { async start() {} },
    recoverCommands: async () => {},
    async publishFinalizedReports() {},
    ...overrides,
  });
}

export function createTestOrphanRepair(
  db: Database,
  {
    publishStatus,
    ...deps
  }: Omit<
    Parameters<typeof createOrphanReportRepair>[0],
    "settleStaleExecution" | "recoverCommands"
  > & {
    publishStatus?(threadId: ThreadId): Promise<void>;
  },
) {
  const delivery = createTestDrizzleDelivery(db, {
    repos: deps.repos,
    eventWriter: deps.eventWriter,
    runClaim: deps.authority,
    ...(deps.toolRegistry ? { toolRegistry: deps.toolRegistry } : {}),
    ...(publishStatus ? { publishStatus } : {}),
    async publishFinalizedReports(reports) {
      for (const report of reports)
        await deps.publisher.publish(report.childThreadId, report.executionTurnId);
    },
  });
  return createOrphanReportRepair({
    ...deps,
    recoverCommands: async () => {},
    retireOrphanedReply: deps.retireOrphanedReply ?? delivery.retireOrphanedReply,
    clearOrphanedTurn: deps.clearOrphanedTurn ?? delivery.clearOrphanedTurn,
    settleStaleExecution: delivery.settleStaleExecution,
  });
}
