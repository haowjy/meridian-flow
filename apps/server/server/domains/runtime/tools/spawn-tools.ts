import { type InvocationPatch, invocationPatchSchema } from "@meridian/contracts/agents";
import {
  type ReturnResultCapture,
  returnResultCaptureSchema,
  type SpawnResult,
} from "@meridian/contracts/spawn";
import { effortLevels } from "@meridian-flow/mars-schema";
import { z } from "zod";
import { renderSpawnOutput, spawnToolResult } from "../spawn/model-spawn-result.js";
import { renderThreadReportOutput } from "../spawn/model-thread-report.js";
import { DraftRefSchema } from "./core-tools.js";
import { spawnHistorySummary, threadHistorySummary } from "./history-summaries.js";
import { modelToolSchema } from "./model-tool-schema.js";
import { renderAsText } from "./tool-content.js";
import { toolFailureResult } from "./tool-executor.js";
import type {
  ReturnResultToolHandlerContext,
  SpawnToolHandlerContext,
  ThreadMessageToolHandlerContext,
  ThreadReportToolHandlerContext,
  ToolRegistration,
} from "./types.js";

const SPAWN_DESCRIPTION =
  "Run a subagent in its own thread. Other tools use its ID (`p2`). Omit `agent` for a general subagent with your model, tools and permissions, not your instructions. A child that stops says what it was missing.";

// The MCP chat's own model is the client's; "your model" in SPAWN_DESCRIPTION would mislead it.
const MCP_SPAWN_DESCRIPTION =
  "Run a Flow subagent in its own Flow chat. Other tools use its ID (`p2`). Omit `agent` for a general subagent on your default Flow model with Flow's tools; name a saved Agent to run that Agent. It runs on Flow and is paid like an in-app subagent (your own provider key where you set one in Flow, else Flow credits). Returns at once: the report arrives with a later Flow tool result in this chat, and thread_report reads it any time. A child that stops says what it was missing.";

const MCP_THREAD_MESSAGE_APPEND =
  "Queues the message and returns at once. A reply arrives with a later Flow tool result only if the other chat sends one; your own subagents report back when they finish.";

const { "disallowed-tools": _authoringToolList, ...invocationPatchShape } =
  invocationPatchSchema.shape;

const SpawnOverridesSchema = z
  .object({
    ...invocationPatchShape,
    effort: z
      .string()
      .describe(
        `Thinking effort: ${effortLevels().join(", ")}. Nearest supported level; omitted or unknown keeps the child's own.`,
      )
      .optional(),
    permission: invocationPatchShape.permission.describe(
      'Lower to "read" so this run cannot edit files; it can\'t raise a read agent to "edit".',
    ),
    disallowed_tools: z
      .array(z.string())
      .describe("Tools this run can't use, on top of the child's own.")
      .optional(),
  })
  .strict()
  .transform(
    ({ disallowed_tools, ...patch }): InvocationPatch => ({
      ...patch,
      ...(disallowed_tools !== undefined ? { "disallowed-tools": disallowed_tools } : {}),
    }),
  );

export const SpawnInputSchema = z
  .object({
    agent: z
      .string()
      .min(1)
      .describe(
        "A Named subagent. Any other saved Agent also starts; pick one only when none of yours fits.",
      )
      .optional(),
    from: z
      .string()
      .min(1)
      .describe(
        'A conversation ref, not a document (or "current"). The child can read it with thread_history; its history is not copied in.',
      )
      .optional(),
    draft: DraftRefSchema.optional().describe(
      'Write target in your current Work: "auto" (Auto-apply), "new" (new draft), draft number (e.g. "2" or "Draft 2"), or unique draft name. Omit to inherit your current write target.',
    ),
    prompt: z.string().min(1).describe("The child's task."),
    name: z
      .string()
      .min(1)
      .describe(
        '2–5 word task label the user sees, e.g. "Chapter 12 continuity check". Not the agent\'s name.',
      )
      .optional(),
    mode: z
      .enum(["foreground", "background"])
      .default("foreground")
      .describe(
        "Foreground waits for the report; background returns at once and notifies you when done.",
      ),
    append_system_prompt: z
      .string()
      .describe("Extra system-prompt text for this run only.")
      .optional(),
    overrides: SpawnOverridesSchema.describe(
      "Per-run overrides; omitted keys keep the child's own.",
    ).optional(),
  })
  .strict();
export type SpawnToolArgs = z.output<typeof SpawnInputSchema>;

const ReturnResultInputSchema = returnResultCaptureSchema.extend({
  summary: returnResultCaptureSchema.shape.summary.describe("Report for the parent."),
  payload: z.unknown().describe("Optional JSON result.").optional(),
  artifacts: returnResultCaptureSchema.shape.artifacts.describe(
    "Meridian document URIs produced by this child.",
  ),
});

const THREAD_MESSAGE_DESCRIPTION = "Send a message to a thread.";

const ThreadMessageInputSchema = z
  .object({
    ref: z
      .string()
      .min(1)
      .refine((ref) => ref !== "current", { message: "Name the thread to message, e.g. p12" })
      .describe('Thread ref such as p3 or c1. Not "current".'),
    message: z.string().min(1),
    mode: z
      .enum(["foreground", "background"])
      .default("background")
      .describe(
        "background (default) queues it and returns; foreground waits for one of your subagents and returns its report. To any other chat, foreground is sent in the background.",
      ),
  })
  .strict();
export type ThreadMessageArgs = z.output<typeof ThreadMessageInputSchema>;

const ThreadReportInputSchema = z
  .object({
    ref: z.string().min(1).describe('Subagent ref such as p3, or "current".'),
  })
  .strict();
export type ThreadReportArgs = z.output<typeof ThreadReportInputSchema>;

export function createSpawnToolRegistrations(): ToolRegistration[] {
  return [
    {
      source: "spawn",
      definition: {
        type: "function",
        name: "thread_report",
        description: "Read a subagent's latest finished report. Does not wait for a running one.",
        inputSchema: modelToolSchema(ThreadReportInputSchema),
      },
      mcp: { offered: true, readOnly: true, chatRefArgs: ["ref"] },
      input: ThreadReportInputSchema,
      execution: {
        type: "server",
        handler: async (input: unknown, ctx: ThreadReportToolHandlerContext) => {
          const result = await ctx.threadReport(input as ThreadReportArgs);
          return "ok" in result ? toolFailureResult(result) : result;
        },
      },
      sequential: true,
      capability: "thread_report",
      renderResult: renderAsText(renderThreadReportOutput),
      historySummary: threadHistorySummary,
      advertise: true,
    },
    {
      source: "spawn",
      definition: {
        type: "function",
        name: "spawn",
        description: SPAWN_DESCRIPTION,
        inputSchema: modelToolSchema(SpawnInputSchema),
      },
      // An MCP call can't hold a foreground child: it would block the chat's other edits and
      // outlast client timeouts. The report comes back through the chat's inbox instead.
      mcp: {
        offered: true,
        description: { replace: MCP_SPAWN_DESCRIPTION },
        connectedAppFixedArgs: { mode: "background" },
        chatRefArgs: ["from"],
      },
      input: SpawnInputSchema,
      execution: {
        type: "server",
        handler: async (input: unknown, ctx: SpawnToolHandlerContext) =>
          spawnToolResult(await ctx.spawn(input as SpawnToolArgs)),
      },
      sequential: true,
      capability: "spawn",
      renderResult: renderAsText(renderSpawnOutput),
      historySummary: spawnHistorySummary,
      advertise: true,
    },
    {
      source: "spawn",
      definition: {
        type: "function",
        name: "thread_message",
        description: THREAD_MESSAGE_DESCRIPTION,
        inputSchema: modelToolSchema(ThreadMessageInputSchema),
      },
      mcp: {
        offered: true,
        description: { append: MCP_THREAD_MESSAGE_APPEND },
        connectedAppFixedArgs: { mode: "background" },
        chatRefArgs: ["ref"],
      },
      input: ThreadMessageInputSchema,
      execution: {
        type: "server",
        handler: async (input: unknown, ctx: ThreadMessageToolHandlerContext) =>
          spawnToolResult(await ctx.threadMessage(input as ThreadMessageArgs)),
      },
      sequential: true,
      capability: "thread_message",
      renderResult: renderAsText(renderSpawnOutput),
      historySummary: spawnHistorySummary,
      advertise: true,
    },
    {
      source: "spawn",
      definition: {
        type: "function",
        name: "return_result",
        description: "Record the report and end this turn. The child chat stays open.",
        inputSchema: modelToolSchema(ReturnResultInputSchema),
      },
      input: ReturnResultInputSchema,
      execution: {
        type: "server",
        handler: async (input: unknown, ctx: ReturnResultToolHandlerContext) =>
          ctx.returnResult(input as ReturnResultCapture),
      },
      capability: "return_result",
      advertise: false,
    },
  ];
}

export type { SpawnResult };
