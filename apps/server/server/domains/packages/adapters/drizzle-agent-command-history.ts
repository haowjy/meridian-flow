import type { UserId } from "@meridian/contracts";
import type { AgentPackageActionHead } from "@meridian/contracts/agents";
import type { StoredResult } from "@meridian/contracts/commands";
import type { Database } from "@meridian/database";
import { agentPackageActionHeads, commands } from "@meridian/database/schema";
import { and, eq, or } from "drizzle-orm";
import { createCommandStore } from "../../../shared/commands/drizzle-commands.js";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { PackageAction } from "../domain/package-inverse.js";
import type { PackageSaver } from "../domain/save-packages.js";
import type { StoredAgentCommand } from "./drizzle-agent-commands.js";

export type StoredPackageAction = StoredAgentCommand<PackageAction<object>>;

export const isPackageAction = (kind: string) =>
  kind === "agent_save" ||
  kind === "agent_revert" ||
  kind === "agent_import" ||
  kind === "agent_update";

export function publicPackageAction<R extends object>({ response, inverse }: PackageAction<R>) {
  return { ...response, undoable: inverse !== undefined };
}

export function createAgentCommandHistory(db: Database, saver: Pick<PackageSaver, "undoPackage">) {
  const store = createCommandStore(db);
  async function read(
    accountId: UserId,
    commandId: string,
  ): Promise<StoredPackageAction | undefined> {
    const found = await store.lookup({ commandId, accountId });
    if (
      found.kind === "stored" &&
      isPackageAction(found.commandKind) &&
      found.outcome.status === "done"
    )
      return found.outcome.result as unknown as StoredPackageAction;
  }

  return {
    async heads(accountId: UserId, projectId?: string): Promise<AgentPackageActionHead[]> {
      const table = agentPackageActionHeads;
      const rows = await db
        .select({ projectId: table.projectId, folder: table.folder, commandId: table.commandId })
        .from(table)
        .where(
          or(eq(table.userId, accountId), projectId ? eq(table.projectId, projectId) : undefined),
        );
      return rows.map((row) => ({
        level: row.projectId ? "project" : "user",
        folder: row.folder,
        commandId: row.commandId,
      }));
    },
    async scope(accountId: UserId, commandId: string) {
      return (await read(accountId, commandId))?.scope;
    },
    async undo(accountId: UserId, commandId: string) {
      // The undo command already holds this scope's owner key. Consume the inverse
      // with the edit, so a second command naming it cannot undo twice.
      const original = await read(accountId, commandId);
      if (!original?.result.inverse) return { changed: 0, kept: 0, affectedFolders: [] };
      const { inverse, ...consumed } = original.result;
      const result = await saver.undoPackage(accountId, original.scope, inverse);
      await currentDrizzleDb(db)
        .update(commands)
        .set({
          outcome: {
            status: "done",
            result: { ...original, result: consumed } as unknown as StoredResult,
          },
        })
        .where(and(eq(commands.id, commandId), eq(commands.accountId, accountId)));
      return { ...result, affectedFolders: result.changed ? original.folders : [] };
    },
  };
}
