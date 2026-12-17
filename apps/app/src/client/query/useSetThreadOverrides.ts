import type { ThreadOverrides } from "@meridian/contracts/threads";
import { useCallback, useMemo } from "react";

import { useCommandDriver, useCommands } from "@/client/commands/driver-context";
import { submitCommand } from "@/client/commands/submit";
import { useCheckThreadCreated } from "@/client/stores";
import type { BoundAgent, CreationAgent } from "@/features/agents/creation-agent";
import {
  projectThreadSetup,
  THREAD_SET_OVERRIDES_KIND,
  type ThreadSetOverridesBody,
  threadOverridesLane,
} from "./thread-overrides-command";

export function useThreadSetup(
  threadId: string,
  overrides: ThreadOverrides,
  { name, definitionRevisionId }: BoundAgent,
): ReturnType<typeof projectThreadSetup> {
  const records = useCommands();
  return useMemo(
    () =>
      projectThreadSetup(records, threadId, {
        overrides,
        boundAgent: { name, definitionRevisionId },
      }),
    [records, threadId, overrides, name, definitionRevisionId],
  );
}

export function useSetThreadSetup(
  threadId: string,
  projectId?: string,
): (next: { overrides: ThreadOverrides; agent?: CreationAgent | null }) => void {
  const driver = useCommandDriver();
  const isCreated = useCheckThreadCreated();
  return useCallback(
    ({ overrides, agent }) => {
      if (!driver || !isCreated(threadId)) return;
      const body: ThreadSetOverridesBody = {
        threadId,
        ...(projectId ? { projectId } : {}),
        overrides,
        ...(agent !== undefined ? { agent } : {}),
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
