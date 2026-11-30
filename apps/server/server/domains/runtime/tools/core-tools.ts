import {
  type AgentEditResultCommand,
  type AgentEditResultV1,
  agentEditResultCommand,
  DOCUMENT_NAMES_DESCRIPTION,
  DOCUMENT_NAMES_HINTS,
  DocumentVersionSchema,
  modelResult,
  ReadToolInputSchema,
  renderAgentEditResult,
  WriteToolInputSchema,
} from "@meridian/agent-edit/integration";
import {
  type QuestionAskPayload,
  questionAskPayloadSchema,
  type ToolContentPart,
} from "@meridian/contracts/threads";
import {
  aiWriteModeSchema,
  INVALID_WORK_NAME,
  INVALID_WORK_STATUS,
  normalizeWorkGoal,
  normalizeWorkName,
  normalizeWorkStatus,
  WORK_STATUS_MAX_LENGTH,
} from "@meridian/contracts/works";
import { z } from "zod";
import { grepDocumentText, readDocumentText, writeDocumentText } from "./document-text.js";
import { renderGrepResult } from "./grep-result.js";
import { documentHistorySummary, workHistorySummary } from "./history-summaries.js";
import { isInvalidArgumentsResult, renderInvalidArguments } from "./invalid-arguments.js";
import { renderLsResult } from "./ls-result.js";
import { modelToolSchema } from "./model-tool-schema.js";
import { renderAsText, textContent } from "./tool-content.js";
import type { RequestToolHandlerContext, ToolExecutionError, ToolRegistration } from "./types.js";
import { renderWorkResult } from "./work-result.js";

const WorkRefSchema = z
  .string()
  .min(1)
  .transform((raw, context) => {
    const trimmed = raw.trim();
    const handle = trimmed.startsWith("@") ? trimmed.slice(1) : trimmed;
    if (!handle) {
      context.addIssue({ code: "custom", message: 'Expected a Work handle, e.g. "w3".' });
      return z.NEVER;
    }
    return handle;
  });

const WorkNameSchema = z
  .string()
  .min(1)
  .transform((raw, context) => {
    const name = normalizeWorkName(raw);
    if (name === INVALID_WORK_NAME) {
      context.addIssue({ code: "custom", message: "must not be blank" });
      return z.NEVER;
    }
    return name;
  });

const WorkGoalSchema = z.string().nullable().transform(normalizeWorkGoal);

const WorkStatusSchema = z
  .string()
  .nullable()
  .transform((raw, context) => {
    const status = normalizeWorkStatus(raw);
    if (status === INVALID_WORK_STATUS) {
      context.addIssue({
        code: "custom",
        message: `must be one to three words and ${WORK_STATUS_MAX_LENGTH} characters or fewer`,
      });
      return z.NEVER;
    }
    return status;
  });

const WorkVerboseSchema = z.boolean().describe("Add dates.").optional();

const WorkSelectorSchema = z.object({
  work: WorkRefSchema.describe('Work handle, e.g. "w3".'),
});

export const WorkCommandSchema = z.discriminatedUnion("command", [
  z
    .object({
      command: z.literal("list"),
      archived: z.boolean().optional(),
      verbose: WorkVerboseSchema,
    })
    .strict()
    .describe("List Works: active, or archived when archived is true."),
  WorkSelectorSchema.extend({ command: z.literal("show"), verbose: WorkVerboseSchema })
    .strict()
    .describe("Show one Work."),
  z
    .object({
      command: z.literal("create"),
      name: WorkNameSchema,
      goal: WorkGoalSchema.describe("Omit, null or blank for no goal.").optional(),
    })
    .strict()
    .describe("Create a Work."),
  WorkSelectorSchema.extend({
    command: z.literal("update"),
    name: WorkNameSchema.optional(),
    goal: WorkGoalSchema.describe("Omit to keep; null or blank clears it.").optional(),
    status: WorkStatusSchema.describe(
      "Where the Work stands in one to three words, e.g. Drafting, Blocked, Done. Omit to keep; null or blank clears it.",
    ).optional(),
  })
    .strict()
    .describe("Change a Work's name, goal or status."),
  WorkSelectorSchema.extend({ command: z.literal("archive") })
    .strict()
    .describe(
      "Archive a Work. Its scratch://, drafts and goal become read-only; its chats continue.",
    ),
  WorkSelectorSchema.extend({ command: z.literal("unarchive") })
    .strict()
    .describe("Unarchive a Work so it can be changed again."),
  WorkSelectorSchema.extend({ command: z.literal("delete") })
    .strict()
    .describe("Delete a Work with its chats and files; restorable for 30 days."),
  z
    .object({
      command: z.literal("switch"),
      work: WorkRefSchema.nullable()
        .optional()
        .describe('Work handle, e.g. "w3"; omit, null or "none" for No Work.'),
    })
    .strict()
    .describe("Move this conversation to another Work."),
  z
    .object({
      command: z.literal("write_mode"),
      mode: aiWriteModeSchema.describe("The AI write mode for this chat."),
    })
    .strict()
    .describe(
      "Change this chat's AI write mode. The current reply finishes in its starting mode; the change applies from the next reply.",
    ),
]);

export type WorkCommand = z.output<typeof WorkCommandSchema>;

const LsToolInputSchema = z
  .object({
    path: z
      .string()
      .min(1)
      .describe("Folder path or context URI; omit to list the roots.")
      .optional(),
    verbose: z.boolean().describe("Add each file's size and when it was last edited.").optional(),
    version: DocumentVersionSchema.optional(),
  })
  .strict();
export type LsToolInput = z.output<typeof LsToolInputSchema>;

const GrepToolInputSchema = z
  .object({
    pattern: z
      .string()
      .min(1)
      .max(512)
      .describe(
        "RE2 regular expression, ripgrep's dialect: no lookaround or backreferences. Matches each line of document text as `read` shows it; `^` and `$` anchor lines. Case-sensitive unless `-i`. Link destinations are not searched.",
      ),
    path: z
      .string()
      .min(1)
      .describe("URI prefix to search under, e.g. kb://, kb://protocols or a document.")
      .optional(),
    glob: z
      .string()
      .min(1)
      .describe(
        "Only addresses below the scheme root matching this glob, e.g. lore/** or *chapter-0*.",
      )
      .optional(),
    output_mode: z
      .enum(["content", "files_with_matches", "count"])
      .describe(
        "content (default): matching passages with block hashes. files_with_matches: file URIs only. count: file URIs with match counts.",
      )
      .optional(),
    "-i": z.boolean().describe("Ignore case.").optional(),
    head_limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .describe("Most files returned; default 50. The result says how many matched in all.")
      .optional(),
    verbose: z.boolean().describe("Show each matching block in full.").optional(),
    version: DocumentVersionSchema.optional(),
  })
  .strict();
export type GrepToolInput = z.output<typeof GrepToolInputSchema>;

export const CORE_TOOL_NAMES = ["read", "write", "work", "ls", "grep", "ask_user"] as const;

export type CoreToolName = (typeof CORE_TOOL_NAMES)[number];
type ServerToolHandler = Extract<ToolRegistration["execution"], { type: "server" }>["handler"];

export type CoreToolHandlers = {
  [Name in Exclude<CoreToolName, "ask_user">]: ServerToolHandler;
};

async function askUser(input: unknown, ctx: RequestToolHandlerContext) {
  const outcome = await ctx.request({ kind: "question", payload: input as QuestionAskPayload });
  return outcome.kind === "refused" ? { isError: true, output: outcome.refusal } : outcome;
}

function renderDocumentResult(tool: "read" | "write") {
  return (result: unknown): string => {
    if (typeof result === "string") return result;
    if (isInvalidArgumentsResult(result)) return renderInvalidArguments(tool, result.issues);
    return renderAgentEditResult(result as AgentEditResultV1);
  };
}

function renderReadResult(result: unknown): ToolContentPart[] {
  const content = textContent(renderDocumentResult("read")(result));
  const file = (result as Partial<AgentEditResultV1> | null)?.file;
  if (file?.given !== "media") return content;
  return [
    ...content,
    {
      type: "media",
      ref: { documentId: file.documentId, uri: file.uri },
      mediaType: file.mediaType,
      sizeBytes: file.sizeBytes,
      ...(file.pageCount !== undefined ? { pageCount: file.pageCount } : {}),
      name: file.name,
    },
  ];
}

function documentExecutionError(command: (error: ToolExecutionError) => AgentEditResultCommand) {
  return (error: ToolExecutionError) =>
    modelResult({
      command: command(error),
      status: error.kind === "arguments_parse" ? "invalid_write" : "internal_error",
      payload: { message: error.message },
    });
}

export function createCoreToolRegistrations(handlers: CoreToolHandlers): ToolRegistration[] {
  return [
    {
      source: "core",
      definition: {
        type: "function",
        name: "read",
        description:
          DOCUMENT_NAMES_DESCRIPTION +
          "\n" +
          "Read a document, or part of it. Results show a block hash before each block; use hashes to target `read` and `write`. `format: edits` lists your edits newest first with undo or revert availability. `before` pages older edits.",
        inputSchema: modelToolSchema(ReadToolInputSchema),
      },
      hints: `${DOCUMENT_NAMES_HINTS} Read a long document's \`outline\` first. Don't show hashes, \`~id\`s or handles to the writer.`,
      input: ReadToolInputSchema,
      execution: { type: "server", handler: handlers.read },
      documentText: readDocumentText,
      historySummary: documentHistorySummary,
      historyKind: "routine",
      sequential: true,
      timeoutMs: 30_000,
      formatExecutionError: documentExecutionError(() => "read"),
      renderResult: renderReadResult,
    },
    {
      source: "core",
      definition: {
        type: "function",
        name: "write",
        description:
          DOCUMENT_NAMES_DESCRIPTION +
          "\n" +
          "Change documents. In draft mode your changes to a document go to its draft, except `scratch://`, which is always edited directly. A list item is a block, and its indentation in the content places it.",
        inputSchema: modelToolSchema(WriteToolInputSchema),
      },
      hints: `${DOCUMENT_NAMES_HINTS} After a move, leave the links to the moved document alone: they follow it.`,
      input: WriteToolInputSchema,
      execution: { type: "server", handler: handlers.write },
      documentText: writeDocumentText,
      historySummary: documentHistorySummary,
      sequential: true,
      documentCommand: true,
      timeoutMs: 30_000,
      formatExecutionError: documentExecutionError((error) =>
        agentEditResultCommand(error.arguments),
      ),
      renderResult: renderAsText(renderDocumentResult("write")),
    },
    {
      source: "core",
      definition: {
        type: "function",
        name: "work",
        description:
          "Manage the project's Works and which Work this conversation is in. A Work's handle (`w1`) addresses it for tools; the writer sees its name.",
        inputSchema: modelToolSchema(WorkCommandSchema),
      },
      hints:
        "Leave `verbose` off unless you need the dates. Set a Work's status when you start in one without it, and keep it current.",
      input: WorkCommandSchema,
      execution: { type: "server", handler: handlers.work },
      capability: "request",
      historySummary: workHistorySummary,
      historyKind: (input) =>
        input.command === "list" || input.command === "show" ? "routine" : "receipt",
      sequential: true,
      timeoutMs: 30_000,
      renderResult: renderAsText(renderWorkResult),
    },
    {
      source: "core",
      definition: {
        type: "function",
        name: "ls",
        description: `${DOCUMENT_NAMES_DESCRIPTION}\nList files and folders.`,
        inputSchema: modelToolSchema(LsToolInputSchema),
      },
      hints: `${DOCUMENT_NAMES_HINTS} Leave \`verbose\` off unless you need sizes and edit times.`,
      input: LsToolInputSchema,
      execution: { type: "server", handler: handlers.ls },
      historyKind: "routine",
      timeoutMs: 30_000,
      renderResult: renderAsText(renderLsResult),
    },
    {
      source: "core",
      definition: {
        type: "function",
        name: "grep",
        description: `${DOCUMENT_NAMES_DESCRIPTION}\nSearch document text across all context files with a regular expression.`,
        inputSchema: modelToolSchema(GrepToolInputSchema),
      },
      hints: `${DOCUMENT_NAMES_HINTS} Leave \`verbose\` off unless you need each matching block in full.`,
      input: GrepToolInputSchema,
      execution: { type: "server", handler: handlers.grep },
      documentText: grepDocumentText,
      historyKind: "routine",
      timeoutMs: 30_000,
      renderResult: renderAsText(renderGrepResult),
    },
    {
      source: "core",
      definition: {
        type: "function",
        name: "ask_user",
        description:
          "Ask the writer up to four questions in one call. Each question has 2–4 options; the writer can also answer in their own words or skip a question. Mark one option per question recommended: it's used for any question the writer leaves unanswered when they walk away. Asking ends your turn, and the answers arrive as this tool's result, one entry per question.",
        inputSchema: modelToolSchema(questionAskPayloadSchema),
      },
      hints:
        "Ask only when an answer changes what you would write and you can't make a reasonable choice; otherwise choose, say what you chose, and continue. Don't ask permission to write: the writer can undo, and your writes aren't gated. Batch related questions into one call, because the writer answers them together. Mark a recommended option only if you have a preference.",
      input: questionAskPayloadSchema,
      execution: { type: "server", handler: askUser },
      capability: "request",
    },
  ];
}
