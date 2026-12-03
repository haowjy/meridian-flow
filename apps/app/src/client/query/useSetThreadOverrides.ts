import type { ThreadOverrides } from "@meridian/contracts/threads";
import { useCallback, useMemo } from "react";

import { useCommandDriver, useCommands } from "@/client/commands/driver-context";
import { submitCommand } from "@/client/commands/submit";
import { useCheckThreadCreated } from "@/client/stores";
import type { BoundAgent, CreationAgent } from "@/features/agents/creation-agent";
import {
  projectThreadAgent,
  projectThreadOverrides,
  THREAD_SET_OVERRIDES_KIND,
  type ThreadSetOverridesBody,
  threadOverridesLane,
} from "./thread-overrides-command";

export function useThreadOverrides(threadId: string, server: ThreadOverrides): ThreadOverrides {
  const records = useCommands();
  return useMemo(
    () => projectThreadOverrides(records, threadId, server),
    [records, threadId, server],
  );
}

export function useThreadBoundAgent(threadId: string, server: BoundAgent): BoundAgent {
  const records = useCommands();
  return useMemo(
    () => projectThreadAgent(records, threadId, server),
    [records, threadId, server.name, server.definitionRevisionId],
  );
}

export function useSetThreadSetup(
  threadId: string,
  projectId?: string,
): (next: { overrides: ThreadOverrides; agent?: CreationAgent }) => void {
  const driver = useCommandDriver();
  const isCreated = useCheckThreadCreated();
  return useCallback(
    ({ overrides, agent }) => {
      if (!driver || !isCreated(threadId)) return;
      const body: ThreadSetOverridesBody = {
        threadId,
        ...(projectId ? { projectId } : {}),
        overrides,
        ...(agent ? { agent } : {}),
      };
      void submitCommand(driver, {
        kind: THREAD_SET_OVERRIDES_KIND,
        lanes: [threadOverridesLane(threadId)],
        body,
      });
    },
    [driver, isCreated, projectId, threadId],
  );
}
