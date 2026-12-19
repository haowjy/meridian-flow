import { type MeridianError, meridianErrorFromSystem } from "@meridian/contracts/errors";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { JsonValue, Thread } from "@meridian/contracts/threads";
import type { TokenizerFamily } from "@meridian-flow/runtime/gateway";
import type { z } from "zod";
import type { ThreadRepositories, ThreadStatusReader } from "../../threads/index.js";
import { renderThreadHistoryOutput } from "../spawn/history-result.js";
import { readThreadHistory, ThreadHistoryInputSchema } from "../spawn/thread-history.js";
import {
  listReadableThreads,
  ThreadLsInputSchema,
  type ThreadLsResult,
} from "../spawn/thread-ls.js";
import {
  searchThreads,
  ThreadSearchInputSchema,
  type ThreadSearchResult,
} from "../spawn/thread-search.js";
import { historyDocumentText } from "./document-text.js";
import { threadHistorySummary } from "./history-summaries.js";
import { modelToolSchema } from "./model-tool-schema.js";
import { renderRefusal } from "./refusal.js";
import { renderAsText } from "./tool-content.js";
import { toolFailureResult } from "./tool-executor.js";
import type { ToolHandlerContext, ToolRegistration, ToolRegistry } from "./types.js";

function renderListingOutput(value: JsonValue): string {
  const result = value as Partial<ThreadLsResult | ThreadSearchResult> | null;
  return typeof result?.listing === "string" ? result.listing : renderRefusal(value);
}

export function createInspectionToolRegistrations(deps: {
  repos: ThreadRepositories;
  statusReader: ThreadStatusReader;
  registry: ToolRegistry;
  tokenizer: (caller: Thread) => Promise<TokenizerFamily | { ok: false; error: MeridianError }>;
}): ToolRegistration[] {
  return [
    {
      source: "core",
      definition: {
        type: "function",
        name: "thread_ls",
        description:
          "List connected conversations: the path from the root to ref, and ref's children.",
        inputSchema: modelToolSchema(ThreadLsInputSchema),
      },
      mcp: { offered: true, readOnly: true, chatRefArgs: ["ref"] },
      input: ThreadLsInputSchema,
      sequential: true,
      historySummary: threadHistorySummary,
      renderResult: renderAsText(renderListingOutput),
      execution: {
        type: "server",
        handler: async (input: unknown, ctx: ToolHandlerContext) => {
          const caller = await deps.repos.threads.findById(ctx.threadId as ThreadId);
          if (!caller)
            return toolFailureResult({
              ok: false,
              error: meridianErrorFromSystem("thread_not_found", "Thread not found"),
            });
          const result = await listReadableThreads({
            ...deps,
            caller,
            input: input as z.output<typeof ThreadLsInputSchema>,
          });
          return "ok" in result ? toolFailureResult(result) : result;
        },
      },
    },
    {
      source: "core",
      definition: {
        type: "function",
        name: "thread_search",
        description:
          "Search this Space's chats by title and message text, newest first. Read a result with thread_history.",
        inputSchema: modelToolSchema(ThreadSearchInputSchema),
      },
      mcp: { offered: true, readOnly: true },
      input: ThreadSearchInputSchema,
      sequential: true,
      renderResult: renderAsText(renderListingOutput),
      execution: {
        type: "server",
        handler: async (input: unknown, ctx: ToolHandlerContext) => {
          const caller = await deps.repos.threads.findById(ctx.threadId as ThreadId);
          if (!caller)
            return toolFailureResult({
              ok: false,
              error: meridianErrorFromSystem("thread_not_found", "Thread not found"),
            });
          const result = await searchThreads({
            repos: deps.repos,
            caller,
            input: input as z.output<typeof ThreadSearchInputSchema>,
          });
          return "ok" in result ? toolFailureResult(result) : result;
        },
      },
    },
    {
      source: "core",
      definition: {
        type: "function",
        name: "thread_history",
        description: "Read the history of this or another conversation in this Space.",
        inputSchema: modelToolSchema(ThreadHistoryInputSchema),
      },
      mcp: { offered: true, readOnly: true, chatRefArgs: ["ref"] },
      input: ThreadHistoryInputSchema,
      sequential: true,
      historySummary: threadHistorySummary,
      documentText: historyDocumentText,
      renderResult: renderAsText(renderThreadHistoryOutput),
      execution: {
        type: "server",
        handler: async (input: unknown, ctx: ToolHandlerContext) => {
          const caller = await deps.repos.threads.findById(ctx.threadId as ThreadId);
          if (!caller)
            return toolFailureResult({
              ok: false,
              error: meridianErrorFromSystem("thread_not_found", "Thread not found"),
            });
          const tokenizer = await deps.tokenizer(caller);
          if (typeof tokenizer !== "string") return toolFailureResult(tokenizer);
          const result = await readThreadHistory({
            ...deps,
            caller,
            input: input as z.output<typeof ThreadHistoryInputSchema>,
            tokenizer,
          });
          return "ok" in result && !result.ok ? toolFailureResult(result) : result;
        },
      },
    },
  ];
}
