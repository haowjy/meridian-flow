import type { UserId } from "@meridian/contracts";
import type { StoredResult } from "@meridian/contracts/commands";
import type { Database } from "@meridian/database";
import { commands } from "@meridian/database/schema";
import { and, eq } from "drizzle-orm";
import { createCommandStore } from "../../../shared/commands/drizzle-commands.js";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { PackageAction } from "../domain/package-inverse.js";
import type { PackageSaver } from "../domain/save-packages.js";
import type { AgentCommand } from "./drizzle-agent-commands.js";

export type StoredPackageAction<R = object> = PackageAction<R> & { scope: AgentCommand["scope"] };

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
    async scope(accountId: UserId, commandId: string) {
      return (await read(accountId, commandId))?.scope;
    },
    async undo(accountId: UserId, commandId: string) {
      // The undo command already holds this scope's owner key. Consume the inverse
      // with the edit, so a second command naming it cannot undo twice.
      const original = await read(accountId, commandId);
      if (!original?.inverse) return { kept: 0 };
      const { inverse, ...consumed } = original;
      const result = await saver.undoPackage(accountId, original.scope, inverse);
      await currentDrizzleDb(db)
        .update(commands)
        .set({ outcome: { status: "done", result: consumed as unknown as StoredResult } })
        .where(and(eq(commands.id, commandId), eq(commands.accountId, accountId)));
      return result;
    },
  };
}
