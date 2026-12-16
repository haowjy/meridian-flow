import type { UserId } from "@meridian/contracts";
import type {
  RevertPackageRequest,
  UndoImportResponse,
  UndoRevertResponse,
} from "@meridian/contracts/agents";
import type { Database } from "@meridian/database";
import { commands } from "@meridian/database/schema";
import { and, eq, sql } from "drizzle-orm";
import { createCommandStore } from "../../../shared/commands/drizzle-commands.js";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { PackageSaver, RevertReceipt } from "../domain/save-packages.js";

type StoredRevert = RevertReceipt["response"] & {
  inverse: RevertReceipt["inverse"];
  scope: Pick<RevertPackageRequest, "level" | "projectId">;
};

type UndoResults = {
  agent_import_undo: Extract<UndoImportResponse, { ok: true }>;
  agent_revert_undo: UndoRevertResponse;
};

export function createAgentCommandHistory(
  db: Database,
  saver: Pick<PackageSaver, "prepareRevert" | "undoRevert">,
) {
  const store = createCommandStore(db);

  async function undoOf<K extends keyof UndoResults>(
    accountId: UserId,
    kind: K,
    commandId: string,
  ) {
    const [prior] = await currentDrizzleDb(db)
      .select({ outcome: commands.outcome })
      .from(commands)
      .where(
        and(
          eq(commands.accountId, accountId),
          eq(commands.kind, kind),
          sql`${commands.outcome}->>'status' = 'done'`,
          sql`${commands.outcome}->'result'->>'undid' = ${commandId}`,
        ),
      )
      .limit(1);
    if (prior?.outcome.status === "done")
      return prior.outcome.result as unknown as UndoResults[K] & { undid: string };
  }

  return {
    undoOf,
    async revert(accountId: UserId, commandId: string): Promise<StoredRevert | undefined> {
      const found = await store.lookup({ commandId, accountId });
      if (
        found.kind === "stored" &&
        found.commandKind === "agent_revert" &&
        found.outcome.status === "done"
      )
        return found.outcome.result as unknown as StoredRevert;
    },
    async prepareRevert(accountId: UserId, request: Omit<RevertPackageRequest, "commandId">) {
      const apply = await saver.prepareRevert(accountId, request);
      return async (): Promise<StoredRevert> => {
        const { response, inverse } = await apply();
        return {
          ...response,
          inverse,
          scope: { level: request.level, projectId: request.projectId },
        };
      };
    },
    async undoRevert(accountId: UserId, undid: string, receipt: StoredRevert) {
      const prior = await undoOf(accountId, "agent_revert_undo", undid);
      const result = prior
        ? { restored: [], kept: [] }
        : await saver.undoRevert(accountId, receipt.scope, receipt.inverse);
      return { ...result, undid };
    },
  };
}
