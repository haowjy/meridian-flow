import { type ChatState, NEUTRAL_CHAT_STATE } from "@meridian/contracts/protocol";
import { useMemo, useSyncExternalStore } from "react";
import { useAccountId } from "@/client/account/account-context";
import {
  getChatSubmissionRevision,
  readChatSubmissions,
  subscribeChatSubmissions,
} from "@/client/chat-submissions";
import { useProjectThreads } from "./useProjectThreads";

const EMPTY_SET: ReadonlySet<string> = new Set();

export function effectiveChatState(
  chatState: ChatState | null | undefined,
  hasUnacceptedSend: boolean,
): ChatState {
  const base = chatState ?? NEUTRAL_CHAT_STATE;
  if (hasUnacceptedSend && base.state !== "working") {
    return { ...base, state: "working", reason: null };
  }
  return base;
}

export function usePendingSendThreadIds(): ReadonlySet<string> {
  const accountId = useAccountId();
  const revision = useSyncExternalStore(
    subscribeChatSubmissions,
    getChatSubmissionRevision,
    getChatSubmissionRevision,
  );
  return useMemo(() => {
    void revision;
    if (!accountId) return EMPTY_SET;
    const entries = readChatSubmissions(accountId);
    let ids: Set<string> | null = null;
    for (const entry of entries) {
      if (entry.posted || entry.state === "rejected" || entry.control) continue;
      if (!ids) ids = new Set();
      ids.add(entry.threadId);
    }
    return ids ?? EMPTY_SET;
  }, [accountId, revision]);
}

export function useChatState(projectId: string, chatId: string | null): ChatState {
  const { threads } = useProjectThreads(projectId);
  const pendingSends = usePendingSendThreadIds();
  return useMemo(() => {
    if (!chatId) return NEUTRAL_CHAT_STATE;
    const thread = threads?.find((item) => item.id === chatId);
    return effectiveChatState(thread?.chatState, pendingSends.has(chatId));
  }, [threads, chatId, pendingSends]);
}
