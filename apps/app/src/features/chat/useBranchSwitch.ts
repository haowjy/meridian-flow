import {
  type BranchSwitchOperation,
  type BranchSwitchPorts,
  type ChatReferenceScope,
  chatReferenceResolver,
  composerDocFromHandedBack,
  createBranchSwitchOperation,
  type UnresolvedBranchSwitch,
} from "@meridian/thread-client";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { deserializeThreadSnapshot, postCommand } from "@/client/api/threads-api";
import { composerSessionDraft } from "@/client/chat-submissions/composer-drafts";
import { useFailureLog } from "@/client/failures/failure-log";
import { threadQueryKeys } from "@/client/query/thread-query-keys";
import { useThreadActions } from "@/client/stores";

export type ChatBranchSwitch = {
  operation: BranchSwitchOperation;
  unresolved: readonly UnresolvedBranchSwitch[];
  pendingTargetTurnId: string | null;
  switchTo: (targetTurnId: string) => void;
};

export function useBranchSwitch(input: {
  threadId: string;
  accountId: string;
  scope: ChatReferenceScope | null;
}): ChatBranchSwitch {
  const { threadId, accountId, scope } = input;
  const actions = useThreadActions();
  const failureLog = useFailureLog();
  const queryClient = useQueryClient();
  const latest = useRef({ actions, scope, queryClient });
  useLayoutEffect(() => {
    latest.current = { actions, scope, queryClient };
  }, [actions, scope, queryClient]);
  const [revision, setRevision] = useState(0);
  const redraw = useCallback(() => setRevision((n) => n + 1), []);

  const draft = useMemo(
    () => composerSessionDraft(accountId, { kind: "chat", id: threadId }),
    [accountId, threadId],
  );

  const operation = useMemo(() => {
    const store: BranchSwitchPorts["store"] = {
      pending: () => draft.branchSwitches,
      record: (command) => draft.recordBranchSwitch(command),
      accept: (requestId, handedBack) => {
        const where = latest.current.scope;
        const resolve = where ? chatReferenceResolver(where) : () => null;
        return draft.receiveBranchSwitch(requestId, composerDocFromHandedBack(handedBack, resolve));
      },
      drop: (requestId) => draft.dropBranchSwitch(requestId),
    };
    return createBranchSwitchOperation({
      threadId,
      ports: {
        failureLog,
        http: postCommand,
        applySnapshot: (snapshot) => {
          latest.current.actions.applyThreadSnapshot(threadId, snapshot);
          latest.current.queryClient.setQueryData(
            threadQueryKeys.snapshot(threadId),
            deserializeThreadSnapshot(snapshot),
          );
        },
        store,
      },
    });
  }, [draft, failureLog, threadId]);

  useEffect(() => {
    operation.open();
    const stopListening = operation.subscribe(redraw);
    void operation.resume();
    const stopWatching = draft.subscribe(() => operation.reconcile());
    return () => {
      stopListening();
      stopWatching();
      operation.close();
    };
  }, [draft, operation, redraw]);

  const switchTo = useCallback(
    (targetTurnId: string) => {
      void operation.switchTo(targetTurnId);
    },
    [operation],
  );

  const unresolved = useMemo(() => operation.unresolved(), [operation, revision]);
  const pendingTargetTurnId = useMemo(() => operation.pendingTargetTurnId(), [operation, revision]);

  return { operation, unresolved, pendingTargetTurnId, switchTo };
}
