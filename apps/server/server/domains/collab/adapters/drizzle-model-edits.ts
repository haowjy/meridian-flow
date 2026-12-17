import type {
  ModelEditCommandResult,
  ModelEditKey,
  ModelEditOutcome,
} from "@meridian/contracts/drafts";
import type { Database } from "@meridian/database";
import { readOwnerFate } from "../../../shared/chat-drafts.js";
import { CommandExistsError } from "../../../shared/commands/command-record.js";
import { lookupCommand, resolveCommand } from "../../../shared/commands/drizzle-commands.js";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { modelEditIds } from "../../../shared/model-edit-ids.js";
import { evidenceFrontiers } from "../../../shared/model-evidence.js";
import { documentOutcomeOf } from "../domain/document-commands.js";
import { ModelEditRefusal, type ModelEdits } from "../domain/model-edit.js";
import type { ModelEvidence } from "../domain/model-evidence.js";
import { runDocumentCommand } from "./drizzle-document-commands.js";

export function createDrizzleModelEdits(
  db: Database,
  seams: Pick<ModelEdits, "write">,
  evidence: Pick<ModelEvidence, "resultStored">,
): ModelEdits {
  async function lookup(key: ModelEditKey): Promise<ModelEditOutcome | null> {
    const ids = modelEditIds(key);
    const found = await lookupCommand(currentDrizzleDb(db), {
      commandId: ids.commandId,
      accountId: key.accountId,
      digest: ids.digest,
    });
    if (found.kind === "none") return null;
    if (found.kind !== "stored" || found.commandKind !== "model_edit")
      throw new Error(`Command ${ids.commandId} is not this call's model edit`);
    return found.outcome as ModelEditOutcome;
  }

  async function stored(key: ModelEditKey): Promise<ModelEditOutcome> {
    const found = await lookup(key);
    if (!found) throw new Error(`Command ${modelEditIds(key).commandId} has no outcome`);
    return found;
  }

  return {
    ...seams,
    lookup,
    writeOwner: (key, owner) =>
      readOwnerFate(db, { projectId: key.projectId, scratchOwner: owner }),

    async run({ key, owner, signal, effect, writesAccountFiles }) {
      const ids = modelEditIds(key);
      let refusedEvidence: Awaited<ReturnType<typeof effect>>["evidence"];
      try {
        const result = await runDocumentCommand<ModelEditCommandResult>(
          db,
          {
            commandId: ids.commandId,
            accountId: key.accountId,
            projectId: key.projectId,
            threadId: key.threadId,
            kind: "model_edit",
            digest: ids.digest,
          },
          async () => {
            refusedEvidence = undefined;
            const ownerFate = await readOwnerFate(db, { ...key, turnId: owner.turnId });
            if (ownerFate === null || signal.reason?.name === "TimeoutError")
              signal.throwIfAborted();
            const done = await effect(ownerFate);
            if (ownerFate === null || signal.reason?.name === "TimeoutError")
              signal.throwIfAborted();
            if (done.evidence)
              await evidence.resultStored({
                projectId: key.projectId,
                ...owner,
                shown: done.evidence.shown,
                frontiers: evidenceFrontiers(ids.blockId, done.evidence),
              });
            return {
              status: done.settled?.some((s) => s.rule === "returned")
                ? ("returned" as const)
                : ("edited" as const),
              toolResult: done.toolResult,
              ...(done.settled ? { settled: done.settled } : {}),
            };
          },
          (cause) => {
            if (!(cause instanceof ModelEditRefusal)) return undefined;
            refusedEvidence = cause.evidence;
            return { status: "refused" as const, toolResult: cause.toolResult };
          },
          writesAccountFiles ? { accounts: [key.accountId] } : undefined,
        );
        return {
          outcome: { status: documentOutcomeOf(result), result },
          ...(refusedEvidence === undefined ? {} : { evidence: refusedEvidence }),
        };
      } catch (cause) {
        if (cause instanceof CommandExistsError) return { outcome: await stored(key) };
        throw cause;
      }
    },

    async resolve(key) {
      const ids = modelEditIds(key);
      await resolveCommand(db, {
        commandId: ids.commandId,
        accountId: key.accountId,
        kind: "model_edit",
        projectId: key.projectId,
        threadId: key.threadId,
        digest: ids.digest,
      });
      return stored(key);
    },
  };
}
