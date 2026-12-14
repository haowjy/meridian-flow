import type { ThreadListItem } from "@meridian/contracts/protocol";
import { useProjectThreads } from "./useProjectThreads";

export type TopChat = { chatId: string; chatRef: string | null };

type ChatThread = Pick<ThreadListItem, "id" | "ref" | "kind" | "parentThreadId">;

export function topChatOf(
  thread: ChatThread | null | undefined,
  threads: readonly ChatThread[] | null | undefined,
): TopChat | null {
  let current = thread ?? null;
  for (let hops = 0; current && hops < 32; hops += 1) {
    if (current.kind !== "subagent" || !current.parentThreadId)
      return { chatId: current.id, chatRef: current.ref ?? null };
    const parentId: string = current.parentThreadId;
    current = threads?.find((candidate) => candidate.id === parentId) ?? null;
  }
  return null;
}

export function useTopChat(
  projectId: string | null,
  thread: ChatThread | null | undefined,
): TopChat | null {
  const { threads } = useProjectThreads(projectId ?? "", { enabled: Boolean(projectId && thread) });
  const listed = thread ? threads?.find((candidate) => candidate.id === thread.id) : undefined;
  return topChatOf(listed ?? thread, threads);
}

export function useTopChatId(
  projectId: string | null,
  threadId: string | null | undefined,
  enabled = true,
): string | null {
  const { threads } = useProjectThreads(projectId ?? "", {
    enabled: Boolean(enabled && projectId && threadId),
  });
  const thread = threadId
    ? (threads?.find((candidate) => candidate.id === threadId) ?? null)
    : null;
  return topChatOf(thread, threads)?.chatId ?? (thread ? null : (threadId ?? null));
}
