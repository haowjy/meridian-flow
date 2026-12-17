import type { CommandDriver, CommandKind, CommandRecord } from "@meridian/command-driver";
import type { AgentSelection } from "@meridian/contracts/agents";
import { apiThreadOverridesPath } from "@meridian/contracts/protocol";
import type { ThreadOverrides } from "@meridian/contracts/threads";
import type { QueryClient } from "@tanstack/react-query";

import type { CommandDomain } from "@/client/commands/driver-context";
import type { BoundAgent, CreationAgent } from "@/features/agents/creation-agent";
import { projectQueryKeys } from "./project-query-keys";
import { threadSetupQueryKeys } from "./thread-query-keys";
import { rereadThenObserve } from "./when-read";

export const THREAD_SET_OVERRIDES_KIND = "thread_set_overrides";

export type ThreadSetOverridesBody = {
  threadId: string;
  projectId?: string;
  overrides: ThreadOverrides;
  agent?: CreationAgent | null;
};

export const threadOverridesLane = (threadId: string) => `thread-overrides:${threadId}`;

export function projectThreadSetup(
  records: readonly CommandRecord[],
  threadId: string,
  server: { overrides: ThreadOverrides; boundAgent: BoundAgent },
): {
  overrides: ThreadOverrides;
  boundAgent: BoundAgent;
  pendingAgent?: AgentSelection | null;
} {
  let overrides: ThreadOverrides | undefined;
  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i];
    if (
      record?.kind !== THREAD_SET_OVERRIDES_KIND ||
      record.state === "never" ||
      (record.state === "done" && record.observed)
    )
      continue;
    const body = record.body as ThreadSetOverridesBody;
    if (body.threadId !== threadId) continue;
    overrides ??= body.overrides;
    if (body.agent !== undefined) {
      return {
        overrides,
        boundAgent: {
          name: body.agent?.name ?? null,
          definitionRevisionId: body.agent?.selection.definitionRevisionId ?? null,
        },
        pendingAgent: record.state === "sending" ? (body.agent?.selection ?? null) : undefined,
      };
    }
  }
  return { ...server, overrides: overrides ?? server.overrides };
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
          body:
            agent === undefined ? { overrides } : { overrides, agent: agent?.selection ?? null },
        };
      },
      onSettled: (record) => {
        const { threadId, projectId, agent } = record.body as ThreadSetOverridesBody;
        const [snapshot, binding, preview] = threadSetupQueryKeys(threadId);
        void client.invalidateQueries({ queryKey: preview });
        const reads: { queryKey: readonly unknown[]; exact?: boolean }[] = [
          { queryKey: snapshot },
          { queryKey: binding },
        ];
        if (projectId && agent !== undefined) {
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
