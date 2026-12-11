import { z } from "zod";
import type { ChatState } from "./chat-state.js";
import type { ThreadVisibility } from "./thread.js";

export interface ProjectChatItem {
  id: string;
  title: string;
  work: { id: string; title: string } | null;
  agentName: string | null;
  lastMessagePreview: string | null;
  lastActivityAt: string;
  chatState: ChatState;
  isFavorite: boolean;
  visibility?: ThreadVisibility;
  userId?: string;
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
