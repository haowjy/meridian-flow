import type { CommandDriver, CommandKind, CommandRecord } from "@meridian/command-driver";
import { apiThreadOverridesPath } from "@meridian/contracts/protocol";
import type { ThreadOverrides } from "@meridian/contracts/threads";
import type { QueryClient } from "@tanstack/react-query";

import type { CommandDomain } from "@/client/commands/driver-context";
import type { BoundAgent, CreationAgent } from "@/features/agents/creation-agent";
import { projectQueryKeys } from "./project-query-keys";
import { threadQueryKeys } from "./thread-query-keys";
import { rereadThenObserve } from "./when-read";

export const THREAD_SET_OVERRIDES_KIND = "thread_set_overrides";

export type ThreadSetOverridesBody = {
  threadId: string;
  projectId?: string;
  overrides: ThreadOverrides;
  agent?: CreationAgent;
};

export const threadOverridesLane = (threadId: string) => `thread-overrides:${threadId}`;

export function projectThreadOverrides(
  records: readonly CommandRecord[],
  threadId: string,
  server: ThreadOverrides,
): ThreadOverrides {
  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i];
    if (
      record?.kind !== THREAD_SET_OVERRIDES_KIND ||
      record.state === "never" ||
      (record.state === "done" && record.observed)
    )
      continue;
    const body = record.body as ThreadSetOverridesBody;
    if (body.threadId === threadId) return body.overrides;
  }
  return server;
}

export function projectThreadAgent(
  records: readonly CommandRecord[],
  threadId: string,
  server: BoundAgent,
): BoundAgent {
  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i];
    if (
      record?.kind !== THREAD_SET_OVERRIDES_KIND ||
      record.state === "never" ||
      (record.state === "done" && record.observed)
    )
      continue;
    const body = record.body as ThreadSetOverridesBody;
    if (body.threadId === threadId && body.agent) {
      return {
        name: body.agent.name,
        definitionRevisionId: body.agent.selection.definitionRevisionId,
      };
    }
  }
  return server;
}

export function threadOverridesDomain(client: QueryClient): CommandDomain {
  let bound: CommandDriver | null = null;
  const kinds: Record<string, CommandKind> = {
    [THREAD_SET_OVERRIDES_KIND]: {
      version: 1,
      migrate: (body) => body as ThreadSetOverridesBody,
      request: ({ body }) => {
        const { threadId, overrides, agent } = body as ThreadSetOverridesBody;
        return {
          method: "PATCH",
          path: apiThreadOverridesPath(threadId),
          body: agent ? { overrides, agent: agent.selection } : { overrides },
        };
      },
      onSettled: (record) => {
        const { threadId, projectId, agent } = record.body as ThreadSetOverridesBody;
        void client.invalidateQueries({ queryKey: threadQueryKeys.swapPreview(threadId) });
        const reads: { queryKey: readonly unknown[]; exact?: boolean }[] = [
          { queryKey: threadQueryKeys.snapshot(threadId) },
          { queryKey: threadQueryKeys.agent(threadId) },
        ];
        if (projectId && agent) {
          reads.push({ queryKey: projectQueryKeys.threads(projectId), exact: true });
        }
        const startedAt = Date.now();
        rereadThenObserve(
          client,
          bound,
          (each) =>
            each.kind === THREAD_SET_OVERRIDES_KIND &&
            (each.body as ThreadSetOverridesBody).threadId === threadId &&
            each.settledAt !== undefined &&
            each.settledAt <= startedAt,
          reads,
        );
      },
    },
  };
  return {
    kinds,
    bind: (driver) => {
      bound = driver;
      return () => {
        if (bound === driver) bound = null;
      };
    },
  };
}
