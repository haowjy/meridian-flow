import type { HandBackResult } from "@meridian/contracts/threads";
import type { AiWriteMode } from "@meridian/contracts/works";
import type { JournalSwitch } from "@meridian/thread-client";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useReducer, useRef } from "react";
import { useOptionalAccountEpochSignal } from "@/client/account/account-context";
import {
  CHAT_SUBMISSIONS_STORAGE_PREFIX,
  getChatSubmissionAccountId,
  getChatSubmissionEpoch,
  submissionReplayChanged,
  subscribeChatSubmissions,
} from "@/client/chat-submissions";
import type { ComposerSubmitEnvelope } from "@/client/chat-submissions/composer-document";
import {
  cleanDeletedChat,
  registerDeletedChatSurface,
} from "@/client/chat-submissions/deleted-chat";
import { ChatSubmissionOwner } from "@/client/chat-submissions/owner";
import { threadAvailability } from "@/client/chat-submissions/thread-availability";
import type { ThreadRunController } from "@/client/copilot/ThreadRunController";
import { useFailureLog } from "@/client/failures/failure-log";
import { useOptionalThreadTransport } from "@/client/providers/TransportProvider";
import { cachedChatTitle } from "@/client/query/project-thread-cache";
import { threadQueryKeys } from "@/client/query/thread-query-keys";
import type { ThreadStoreActions } from "@/client/stores";

const NO_SWITCHES: readonly JournalSwitch[] = [];

export function useChatSubmissions(
  threadId: string,
  projectId: string,
  accountId: string,
  controller: ThreadRunController,
  actions: ThreadStoreActions,
  focusComposer: () => void,
  dissolveChat: () => void,
  deletion?: { visible: boolean; leave(moved: boolean): void },
  onHandedBack?: (requestId: string, handedBack: HandBackResult["handedBack"]) => void,
  onRestoreEdit?: (editOfTurnId: string) => void,
) {
  const queryClient = useQueryClient();
  const failureLog = useFailureLog();
  const transport = useOptionalThreadTransport();
  const accountSignal = useOptionalAccountEpochSignal();
  const driver = useRef<ChatSubmissionOwner | null>(null);
  const [, render] = useReducer((value: number) => value + 1, 0);
  const latest = useRef({
    actions,
    focusComposer,
    dissolveChat,
    deletion,
    onHandedBack,
    onRestoreEdit,
  });
  useLayoutEffect(() => {
    latest.current = {
      actions,
      focusComposer,
      dissolveChat,
      deletion,
      onHandedBack,
      onRestoreEdit,
    };
  }, [actions, deletion, dissolveChat, focusComposer, onHandedBack, onRestoreEdit]);

  useEffect(() => {
    const lifetime = new AbortController();
    const epoch = getChatSubmissionEpoch();
    const signal = accountSignal
      ? AbortSignal.any([accountSignal, lifetime.signal])
      : lifetime.signal;
    const current = () =>
      !signal.aborted &&
      getChatSubmissionAccountId() === accountId &&
      getChatSubmissionEpoch() === epoch;
    const owner = new ChatSubmissionOwner({
      failureLog,
      accountId,
      threadId,
      projectId,
      signal,
      current,
      controller,
      queryClient,
      actions: latest.current.actions,
      changed: render,
      focusComposer: () => latest.current.focusComposer(),
      dissolveChat: () => latest.current.dissolveChat(),
      onHandedBack: (requestId, handedBack) => latest.current.onHandedBack?.(requestId, handedBack),
      onRestoreEdit: (editOfTurnId) => latest.current.onRestoreEdit?.(editOfTurnId),
    });
    const unregisterDeletion = registerDeletedChatSurface(accountId, threadId, {
      visible: () => latest.current.deletion?.visible ?? false,
      leave: (moved) => latest.current.deletion?.leave(moved),
    });
    driver.current = owner;
    owner.rebuild();
    const availability = threadAvailability(
      queryClient.getQueryState(threadQueryKeys.snapshot(threadId))?.error,
      accountId,
    );
    if (availability === "deleted" || availability === "project-deleted")
      void cleanDeletedChat(
        accountId,
        threadId,
        projectId,
        availability,
        undefined,
        false,
        undefined,
        cachedChatTitle(queryClient, threadId),
      ).catch(reportError);
    const drive = () => {
      if (current()) void owner.driver.drive(threadId);
    };
    const wake = () => {
      if (current()) void owner.driver.wake(threadId);
    };
    drive();
    const unsubscribe = subscribeChatSubmissions(owner.rebuild);
    const storage = (event: StorageEvent) => {
      if (event.storageArea !== window.localStorage) return;
      if (
        event.key !== null &&
        !event.key.startsWith(`${CHAT_SUBMISSIONS_STORAGE_PREFIX}${accountId}:`)
      )
        return;
      owner.rebuild();
      if (event.key === null || submissionReplayChanged(event.oldValue, event.newValue)) drive();
    };
    window.addEventListener("storage", storage);
    window.addEventListener("online", wake);
    window.addEventListener("focus", wake);
    const unsubscribeQuery = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "error" &&
        current() &&
        JSON.stringify(event.query.queryKey) === JSON.stringify(threadQueryKeys.snapshot(threadId))
      ) {
        const availability = threadAvailability(event.query.state.error, accountId);
        if (availability === "deleted" || availability === "project-deleted")
          void cleanDeletedChat(
            accountId,
            threadId,
            projectId,
            availability,
            undefined,
            false,
            undefined,
            cachedChatTitle(queryClient, threadId),
          ).catch(reportError);
      }
      if (
        event.type === "updated" &&
        event.action.type === "success" &&
        JSON.stringify(event.query.queryKey) === JSON.stringify(threadQueryKeys.snapshot(threadId))
      )
        drive();
    });
    const unsubscribeConnection = transport?.onConnectionState((state) => {
      if (state.kind === "connected") wake();
    });
    return () => {
      unregisterDeletion();
      lifetime.abort();
      owner.dispose();
      if (driver.current === owner) driver.current = null;
      unsubscribe();
      unsubscribeQuery();
      unsubscribeConnection?.();
      window.removeEventListener("storage", storage);
      window.removeEventListener("online", wake);
      window.removeEventListener("focus", wake);
    };
  }, [
    threadId,
    projectId,
    accountId,
    controller,
    accountSignal,
    queryClient,
    transport,
    failureLog,
  ]);

  return {
    presentation: driver.current?.presentation,
    submit: (envelope: ComposerSubmitEnvelope, options?: { editOfTurnId?: string }) =>
      driver.current?.submit(envelope, options) ?? Promise.resolve(false),
    switches: {
      pending: driver.current?.switches ?? NO_SWITCHES,
      submit: (id: string, mode: AiWriteMode) => driver.current?.submitSwitch(id, mode) ?? false,
      retry: (id: string) => driver.current?.retrySwitch(id),
      withdraw: (id: string) => driver.current?.withdrawSwitch(id) ?? Promise.resolve("admitted"),
    },
  };
}
