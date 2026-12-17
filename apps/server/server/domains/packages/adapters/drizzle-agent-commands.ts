import type { CommandId, ProjectId, UserId } from "@meridian/contracts";
import type { AgentsLevel } from "@meridian/contracts/agents";
import type { CommandKind } from "@meridian/contracts/commands";
import type { Database } from "@meridian/database";
import {
  CommandConflictError,
  CommandExistsError,
  commandDigest,
} from "../../../shared/commands/command-record.js";
import { createCommandStore } from "../../../shared/commands/drizzle-commands.js";
import type { RunWrite } from "../domain/import/write-import-level.js";

export type AgentCommand = {
  accountId: UserId;
  commandId: CommandId;
  kind: CommandKind;
  scope: { level: AgentsLevel; projectId?: string; folder?: string };
  body: object;
};

export type StoredAgentCommand<R> = {
  scope: Pick<AgentCommand["scope"], "level" | "projectId">;
  result: R;
};

class Replan extends Error {}

export function createAgentCommands(
  db: Database,
  hint?: (accountId: UserId, projectId: string | undefined, level: AgentsLevel) => void,
) {
  const store = createCommandStore(db);

  return async function run<R extends object>(
    { accountId, commandId, kind, scope, body }: AgentCommand,
    plan: (write: RunWrite<R>) => Promise<R>,
    outcomeOf: (result: R) => "done" | "refused" = () => "done",
  ): Promise<R> {
    const projectId = scope.level === "project" ? (scope.projectId as ProjectId) : undefined;
    const digest = commandDigest({ accountId, projectId, kind, selectors: {}, body });
    const envelope = { commandId, accountId, projectId, kind, digest };
    const stored = async () => {
      const found = await store.lookup(envelope);
      if (found.kind === "none") return null;
      if (
        found.kind === "conflict" ||
        found.commandKind !== kind ||
        found.outcome.status === "never"
      )
        throw new CommandConflictError(commandId);
      return (found.outcome.result as unknown as StoredAgentCommand<R>).result;
    };
    const prior = await stored();
    if (prior !== null) return prior;

    let committed = false;
    async function write<Value extends R | undefined>(
      effect: () => Promise<Value>,
    ): Promise<Value> {
      try {
        const stored = await store.run<StoredAgentCommand<R>>(
          envelope,
          async () => {
            const answer = await effect();
            if (answer === undefined) throw new Replan();
            const result = answer as R;
            if (("inverse" in result && result.inverse) || ("changed" in result && result.changed))
              hint?.(accountId, scope.projectId, scope.level);
            return {
              result,
              scope: { level: scope.level, projectId: scope.projectId },
            };
          },
          {
            outcomeOf: (stored) => outcomeOf(stored.result),
            writeAccounts: scope.level === "user" ? [accountId] : [],
          },
        );
        committed = true;
        return stored.result as Value;
      } catch (cause) {
        // Only an effect that returned undefined can ask for a new plan.
        if (cause instanceof Replan) return undefined as Value;
        throw cause;
      }
    }

    try {
      const result = await plan(write);
      // A plan can answer without entering a write (for example, an up-to-date import).
      return committed ? result : write(async () => result);
    } catch (cause) {
      if (!(cause instanceof CommandExistsError)) throw cause;
      const result = await stored();
      if (result === null) throw cause;
      return result;
    }
  };
}
