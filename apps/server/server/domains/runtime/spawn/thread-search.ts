import { formatHandleLabel, UNTITLED_CHAT_LABEL } from "@meridian/contracts/handles";
import type { Thread } from "@meridian/contracts/threads";
import { z } from "zod";
import type { ThreadRepositories } from "../../threads/index.js";
import { InvalidChatFeedCursorError, searchProjectChats } from "../../threads/index.js";
import { threadReadError } from "./resolve-readable-thread.js";

export const ThreadSearchInputSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe("Text to find in chat titles and in the writer's and AI's messages."),
    cursor: z.string().min(1).describe("From a previous result, for more matches.").optional(),
  })
  .strict();

export interface ThreadSearchResult {
  listing: string;
}

export async function searchThreads({
  repos,
  caller,
  input,
}: {
  repos: Pick<ThreadRepositories, "chatFeed">;
  caller: Thread;
  input: z.output<typeof ThreadSearchInputSchema>;
}) {
  let page: Awaited<ReturnType<typeof searchProjectChats>>;
  try {
    page = await searchProjectChats({
      repository: repos.chatFeed,
      projectId: caller.projectId,
      userId: caller.userId,
      search: input.query,
      cursor: input.cursor ?? null,
    });
  } catch (cause) {
    if (cause instanceof InvalidChatFeedCursorError)
      return threadReadError("invalid_cursor", "Invalid chat search cursor");
    throw cause;
  }
  if (page.items.length === 0)
    return {
      listing: `No ${input.cursor ? "more " : ""}chats match ${JSON.stringify(input.query)}.`,
    } satisfies ThreadSearchResult;
  const lines = page.items.flatMap((item) => [
    [
      `${formatHandleLabel(item.ref ?? item.id, item.title, UNTITLED_CHAT_LABEL)}${item.id === caller.id ? " (you)" : ""}`,
      item.lastActivityAt.slice(0, 16).replace("T", " "),
    ].join("  "),
    ...(item.match ? [`     ${JSON.stringify(item.match.snippet)}`] : []),
  ]);
  if (page.nextCursor)
    lines.push(
      `…more: thread_search(${JSON.stringify({ query: input.query, cursor: page.nextCursor })})`,
    );
  return { listing: lines.join("\n") } satisfies ThreadSearchResult;
}
