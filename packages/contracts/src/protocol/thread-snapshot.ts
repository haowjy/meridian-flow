import { z } from "zod";
import { threadAskSchema } from "../threads/asks.js";
import { chatStateSchema } from "../threads/chat-state.js";
import { threadSchema } from "../threads/thread.js";
import { turnSchema } from "../threads/turn.js";
import { threadLiveStateSchema } from "./ws-protocol.js";

export const threadSnapshotInheritedSchema = z.object({
  turns: z.array(turnSchema),
  ownerByTurnId: z.record(z.string(), z.string()),
  owners: z.array(
    z.object({
      threadId: z.string(),
      ref: z.string(),
      title: z.string().nullable(),
      trashed: z.boolean(),
    }),
  ),
});

export const threadSnapshotSchema = z.object({
  threadId: z.string(),
  thread: threadSchema,
  turns: z.array(turnSchema),
  asks: z.array(threadAskSchema).default([]),
  liveState: threadLiveStateSchema.extend({
    resumeAfterSeq: z.string().regex(/^(0|[1-9]\d*)$/),
  }),
  nextSeq: z.string().regex(/^(0|[1-9]\d*)$/),
  chatState: chatStateSchema,
  threadUsage: z.object({
    inputTokens: z.number(),
    cacheReadTokens: z.number(),
    cacheReportedInputTokens: z.number(),
    cacheReportedCalls: z.number(),
    cacheWriteTokens: z.number(),
    outputTokens: z.number(),
    cacheResets: z.number(),
  }),
  ancestors: z.array(
    z.object({ id: z.string(), title: z.string().nullable(), agentName: z.string().nullable() }),
  ),
  hasOlderTurns: z.boolean().optional(),
  olderCursor: z.string().nullable().optional(),
  olderTurnsFailed: z.boolean().optional(),
  inherited: threadSnapshotInheritedSchema.optional(),
});

export type ThreadSnapshotResponse = z.infer<typeof threadSnapshotSchema>;
export type ThreadSnapshotAncestor = ThreadSnapshotResponse["ancestors"][number];
