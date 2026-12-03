import { type ChatState, NEUTRAL_CHAT_STATE } from "@meridian/contracts/protocol";
import { useMemo, useSyncExternalStore } from "react";
import { useAccountId } from "@/client/account/account-context";
import { readChatSubmissionSnapshot, subscribeChatSubmissions } from "@/client/chat-submissions";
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
  const entries = useSyncExternalStore(
    subscribeChatSubmissions,
    () => (accountId ? readChatSubmissionSnapshot(accountId) : null),
    () => null,
  );
  return useMemo(() => {
    if (!entries || entries.length === 0) return EMPTY_SET;
    let ids: Set<string> | null = null;
    for (const entry of entries) {
      if (entry.posted || entry.state === "rejected" || entry.control) continue;
      if (!ids) ids = new Set();
      ids.add(entry.threadId);
    }
    return ids ?? EMPTY_SET;
  }, [entries]);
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
