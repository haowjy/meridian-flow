import type { CommandId, ProjectId, UserId } from "@meridian/contracts";
import type {
  RevertPackageRequest,
  RevertPackageResponse,
  UndoRevertRequest,
} from "@meridian/contracts/agents";
import type { CommandKind, CommandOutcome } from "@meridian/contracts/commands";
import type { Database } from "@meridian/database";
import { commands } from "@meridian/database/schema";
import { eq } from "drizzle-orm";
import {
  CommandConflictError,
  CommandExistsError,
  commandDigest,
} from "../../../shared/commands/command-record.js";
import { createCommandStore } from "../../../shared/commands/drizzle-commands.js";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { PackageSaver, RevertReceipt } from "../domain/save-packages.js";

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
  const store = createCommandStore(db);

  async function execute<R>(
    accountId: UserId,
    id: string,
    scope: Scope,
    kind: CommandKind,
    body: unknown,
    prepare: () => Promise<() => Promise<R>>,
  ): Promise<R> {
    const commandId = id as CommandId;
    const projectId = scope.projectId as ProjectId | undefined;
    const digest = commandDigest({ accountId, projectId, kind, selectors: {}, body });
    async function stored() {
      const found = await store.lookup({ commandId, accountId, digest });
      if (found.kind === "none") return null;
      if (found.kind === "stored" && found.commandKind === kind && found.outcome.status === "done")
        return { result: found.outcome.result as R };
      throw new CommandConflictError(commandId);
    }
    const replay = await stored();
    if (replay) return replay.result;
    const effect = await prepare();
    try {
      return await store.run({ accountId, projectId, commandId, kind, digest }, effect, {
        outcomeOf: () => "done",
        writeAccounts: scope.level === "user" ? [accountId] : [],
      });
    } catch (cause) {
      if (cause instanceof CommandExistsError) {
        const retry = await stored();
        if (retry) return retry.result;
      }
      throw cause;
    }
  }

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
        accountId,
        commandId,
        scope,
        "agent_revert",
        request,
        async () => {
          const apply = await saver.prepareRevert(accountId, { ...request, ...scope });
          return async (): Promise<StoredRevert> => {
            const { response, inverse } = await apply();
            return { ...response, inverse, scope };
          };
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
        accountId,
        commandId,
        scope,
        "agent_revert_undo",
        revertCommandId,
        async () => async () => {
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
        },
      );
    },
  };
}
