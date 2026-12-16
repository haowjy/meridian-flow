import type { CommandId, UserId } from "@meridian/contracts";
import type {
  RevertPackageRequest,
  RevertPackageResponse,
  UndoRevertRequest,
} from "@meridian/contracts/agents";
import type { CommandOutcome } from "@meridian/contracts/commands";
import type { Database } from "@meridian/database";
import { commands } from "@meridian/database/schema";
import { eq } from "drizzle-orm";
import { createCommandStore } from "../../../shared/commands/drizzle-commands.js";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { PackageSaver, RevertReceipt } from "../domain/save-packages.js";

import { createAgentCommands } from "./drizzle-agent-commands.js";

type Scope = Pick<RevertPackageRequest, "level" | "projectId">;
type StoredRevert = RevertPackageResponse & {
  inverse: RevertReceipt["inverse"];
  scope: Scope;
  undone?: true;
};
type Authorize = (projectId: string) => Promise<unknown>;

export function createPackageReverts(
  db: Database,
  saver: Pick<PackageSaver, "prepareRevert" | "undoRevert">,
) {
  const execute = createAgentCommands(db);
  const store = createCommandStore(db);

  async function findRevert(accountId: UserId, id: string): Promise<StoredRevert | undefined> {
    const found = await store.lookup({ commandId: id, accountId });
    if (
      found.kind === "stored" &&
      found.commandKind === "agent_revert" &&
      found.outcome.status === "done"
    )
      return found.outcome.result as unknown as StoredRevert;
  }

  return {
    async revert(
      accountId: UserId,
      { commandId, ...request }: RevertPackageRequest,
      authorize: Authorize,
    ) {
      const scope = {
        level: request.level,
        projectId: request.level === "project" ? request.projectId : undefined,
      };
      if (scope.projectId) await authorize(scope.projectId);
      const result = await execute(
        {
          accountId,
          commandId: commandId as CommandId,
          scope,
          kind: "agent_revert",
          body: request,
        },
        async (write): Promise<StoredRevert> => {
          const apply = await saver.prepareRevert(accountId, { ...request, ...scope });
          return write(async () => {
            const { response, inverse } = await apply();
            return { ...response, inverse, scope };
          });
        },
      );
      const { reverted, undoable } = result;
      return { reverted, undoable };
    },

    async undo(
      accountId: UserId,
      { commandId, revertCommandId }: UndoRevertRequest,
      authorize: Authorize,
    ) {
      const original = await findRevert(accountId, revertCommandId);
      if (!original) return { restored: [], kept: [] };
      const { scope } = original;
      if (scope.projectId) await authorize(scope.projectId);
      return execute(
        {
          accountId,
          commandId: commandId as CommandId,
          scope,
          kind: "agent_revert_undo",
          body: revertCommandId,
        },
        async (write) =>
          write(async () => {
            const receipt = await findRevert(accountId, revertCommandId);
            if (!receipt || receipt.undone) return { restored: [], kept: [] };
            const result = await saver.undoRevert(accountId, scope, receipt.inverse);
            const { inverse: _, ...summary } = receipt;
            const outcome = {
              status: "done",
              result: { ...summary, inverse: { files: {} }, undone: true },
            } satisfies CommandOutcome<StoredRevert>;
            await currentDrizzleDb(db)
              .update(commands)
              .set({ outcome: outcome as unknown as CommandOutcome })
              .where(eq(commands.id, revertCommandId as CommandId));
            return result;
          }),
      );
    },
  };
}
