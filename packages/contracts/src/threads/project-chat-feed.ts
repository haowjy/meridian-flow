import { z } from "zod";
import type { ChatState } from "./chat-state.js";
import type { ThreadVisibility } from "./thread.js";

export type ChatWorkFilter =
  | { kind: "all" }
  | { kind: "work"; workId: string; includeUnassigned?: boolean }
  | { kind: "excludeWork"; workId: string; excludeUnassigned?: boolean };

export function matchesChatWorkFilter(
  filter: ChatWorkFilter | undefined,
  workId: string | null | undefined,
): boolean {
  if (workId === undefined || !filter || filter.kind === "all") return true;
  switch (filter.kind) {
    case "work":
      return workId === filter.workId || (Boolean(filter.includeUnassigned) && workId === null);
    case "excludeWork":
      return filter.excludeUnassigned
        ? workId !== null && workId !== filter.workId
        : workId !== filter.workId;
  }
}

export interface ProjectChatHelper {
  id: string;
  title: string;
  lastActivityAt: string;
  chatState: ChatState;
  visibility?: ThreadVisibility;
  userId?: string;
}

/** Why a search found a chat whose title doesn't contain the query: a message that does. */
export interface ProjectChatMatch {
  turnId: string;
  snippet: string;
  /** `[start, end)` offsets into `snippet`, in UTF-16 code units. */
  highlights: Array<[number, number]>;
}

export interface ProjectChatItem {
  id: string;
  /** The chat's handle for agents, such as `c12`. */
  ref?: string;
  title: string;
  work: { id: string; title: string } | null;
  agentName: string | null;
  lastMessagePreview: string | null;
  lastActivityAt: string;
  chatState: ChatState;
  isFavorite: boolean;
  isLocalChangeLog?: boolean;
  visibility?: ThreadVisibility;
  userId?: string;
  runningHelpers?: ProjectChatHelper[];
  match?: ProjectChatMatch;
}

export interface ProjectChatFeedPage {
  items: ProjectChatItem[];
  nextCursor: string | null;
}

export const updateThreadUserStateRequestSchema = z
  .object({
    isFavorite: z.boolean(),
  })
  .strict();

export type UpdateThreadUserStateRequest = z.infer<typeof updateThreadUserStateRequestSchema>;

export interface UpdateThreadUserStateResponse {
  threadId: string;
  isFavorite: boolean;
}
