import {
  type ChatReferenceScope,
  chatReferenceResolver,
  composerDocFromHandedBack,
  createHandBackOperation,
  type HandBackOperation,
  type HandBackPorts,
  type RunStatePort,
  type StopFacts,
  type UnresolvedHandBack,
} from "@meridian/thread-client";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { deserializeThreadSnapshot, postCommand } from "@/client/api/threads-api";
import { composerSessionDraft } from "@/client/chat-submissions/composer-drafts";
import { useFailureLog } from "@/client/failures/failure-log";
import { threadQueryKeys } from "@/client/query/thread-query-keys";
import { useRunState, useThreadActions } from "@/client/stores";

export type ChatHandBack = {
  operation: HandBackOperation;
  unresolved: readonly UnresolvedHandBack[];
  stopFacts: StopFacts;
  pendingBranchTargetTurnId: string | null;
  switchTo: (targetTurnId: string) => void;
};

export function useHandBack(input: {
  threadId: string;
  accountId: string;
  scope: ChatReferenceScope | null;
}): ChatHandBack {
  const { threadId, accountId, scope } = input;
  const actions = useThreadActions();
  const failureLog = useFailureLog();
  const queryClient = useQueryClient();
  const view = useRunState(threadId);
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
    const runState: RunStatePort = {
      receive: (record) =>
        latest.current.actions.dispatchRunState(threadId, { type: "snapshot", runState: record }),
      addIntent: (id, candidates) =>
        latest.current.actions.dispatchRunState(threadId, {
          type: "intent",
          intent: { kind: "handBack", id, candidates, failed: false, answer: null },
        }),
      answerIntent: (id, version) =>
        latest.current.actions.dispatchRunState(threadId, {
          type: "answer",
          kind: "handBack",
          id,
          version,
        }),
      failIntent: (id) =>
        latest.current.actions.dispatchRunState(threadId, { type: "failHandBack", id }),
      dropIntent: (id) =>
        latest.current.actions.dispatchRunState(threadId, { type: "drop", kind: "handBack", id }),
    };
    const store: HandBackPorts["store"] = {
      pending: () => draft.handBacks,
      record: (command) => draft.recordHandBack(command),
      accept: (requestId, handedBack) => {
        const where = latest.current.scope;
        const resolve = where ? chatReferenceResolver(where) : () => null;
        return draft.receiveHandBack(requestId, composerDocFromHandedBack(handedBack, resolve));
      },
      drop: (requestId) => draft.dropHandBack(requestId),
    };
    return createHandBackOperation({
      threadId,
      ports: {
        failureLog,
        http: postCommand,
        runState,
        removeTurns: (ids, version) => latest.current.actions.removeTurns(threadId, ids, version),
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
  }, [draft, threadId, failureLog]);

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

  useEffect(() => operation.reconcile(view), [operation, view]);

  const switchTo = useCallback(
    (targetTurnId: string) => {
      void operation.press({ kind: "branch", targetTurnId });
    },
    [operation],
  );

  const unresolved = useMemo(() => operation.unresolved(), [operation, revision]);
  const stopFacts = useMemo(() => operation.stopFacts(), [operation, revision]);
  const pendingBranchTargetTurnId = useMemo(
    () => operation.pendingBranchTargetTurnId(),
    [operation, revision],
  );
  return { operation, unresolved, stopFacts, pendingBranchTargetTurnId, switchTo };
}
