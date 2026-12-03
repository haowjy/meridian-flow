import {
  type AgentEditResultCommand,
  type AgentEditResultV1,
  DeleteToolInputSchema,
  DOCUMENT_NAMES_DESCRIPTION,
  type DocumentToolCommand,
  DocumentVersionSchema,
  documentToolCommand,
  EditToolInputSchema,
  MoveToolInputSchema,
  modelResult,
  ReadToolInputSchema,
  renderAgentEditResult,
  toDeleteCommand,
  toEditCommand,
  toMoveCommand,
  toUndoCommand,
  toWriteCommand,
  UndoToolInputSchema,
  WriteFileToolInputSchema,
} from "@meridian/agent-edit/integration";
import { DOCUMENT_MUTATION_TOOLS } from "@meridian/contracts/agents";
import {
  askUserInputSchema,
  type QuestionAskPayload,
  type ToolContentPart,
} from "@meridian/contracts/threads";
import {
  aiWriteModeSchema,
  INVALID_WORK_NAME,
  normalizeWorkGoal,
  normalizeWorkName,
  normalizeWorkStatus,
} from "@meridian/contracts/works";
import { z } from "zod";
import {
  editDocumentText,
  grepDocumentText,
  readDocumentText,
  undoDocumentText,
  writeDocumentText,
} from "./document-text.js";
import { renderGrepResult } from "./grep-result.js";
import { documentHistorySummary, workHistorySummary } from "./history-summaries.js";
import { isInvalidArgumentsResult, renderInvalidArguments } from "./invalid-arguments.js";
import { renderLsResult } from "./ls-result.js";
import { modelToolSchema } from "./model-tool-schema.js";
import { renderAsText, textContent } from "./tool-content.js";
import type {
  RequestToolHandlerContext,
  ToolExecutionError,
  ToolHandler,
  ToolHandlerContext,
  ToolRegistration,
} from "./types.js";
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

const WorkStatusSchema = z.string().nullable().transform(normalizeWorkStatus);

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
      "Where the Work stands, e.g. Drafting, Blocked, Done. Omit to keep; null or blank clears it.",
    ).optional(),
  })
    .strict()
    .describe("Change a Work's name, goal or status."),
  WorkSelectorSchema.extend({ command: z.literal("archive") })
    .strict()
    .describe(
      "Archive a Work. Its chats continue, but you can't switch a chat into it until it is unarchived.",
    ),
  WorkSelectorSchema.extend({ command: z.literal("unarchive") })
    .strict()
    .describe("Unarchive a Work so chats can switch to it again."),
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

function withAliases<T extends z.ZodType>(schema: T, aliases: Record<string, string>) {
  return z.preprocess((input) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) return input;
    const fields = { ...input } as Record<string, unknown>;
    for (const [alias, canonical] of Object.entries(aliases)) {
      if (!(canonical in fields) && alias in fields) fields[canonical] = fields[alias];
      delete fields[alias];
    }
    return fields;
  }, schema);
}

const LsToolInputSchema = withAliases(
  z
    .object({
      path: z
        .string()
        .min(1)
        .describe("Folder path, e.g. `/` or `manuscript/`; omit to list all available roots.")
        .optional(),
      glob: z.string().min(1).describe("Only paths matching this glob.").optional(),
      verbose: z.boolean().describe("Add each file's size and when it was last edited.").optional(),
      version: DocumentVersionSchema.optional(),
    })
    .strict(),
  { dir_path: "path", pattern: "glob" },
);
export type LsToolInput = z.output<typeof LsToolInputSchema>;

const GrepToolInputSchema = withAliases(
  z
    .object({
      pattern: z
        .string()
        .min(1)
        .max(512)
        .describe(
          "RE2 regular expression, ripgrep's dialect: no lookaround or backreferences. Matches each line of document text as `read` shows it; `^` and `$` anchor lines. Case-sensitive unless `ignoreCase`. Link destinations are not searched.",
        ),
      path: z
        .string()
        .min(1)
        .describe("Path to search under, e.g. kb/, kb/protocols or a document.")
        .optional(),
      glob: z
        .string()
        .min(1)
        .describe(
          "Only paths below the source folder matching this glob, e.g. lore/** or *chapter-0*.",
        )
        .optional(),
      outputMode: z
        .enum(["content", "files_with_matches", "count"])
        .describe(
          "content (default): matching passages with block hashes. files_with_matches: file paths only. count: file paths with match counts.",
        )
        .optional(),
      ignoreCase: z.boolean().describe("Ignore case.").optional(),
      limit: z
        .number()
        .int()
        .min(1)
        .max(500)
        .describe("Most files returned; default 50. The result says how many matched in all.")
        .optional(),
      verbose: z.boolean().describe("Show each matching block in full.").optional(),
      version: DocumentVersionSchema.optional(),
    })
    .strict(),
  { dir_path: "path", "-i": "ignoreCase", output_mode: "outputMode", head_limit: "limit" },
);
export type GrepToolInput = z.output<typeof GrepToolInputSchema>;

export const CORE_TOOL_NAMES = [
  "read",
  ...DOCUMENT_MUTATION_TOOLS,
  "work",
  "ls",
  "grep",
  "ask_user",
] as const;

export type CoreToolName = (typeof CORE_TOOL_NAMES)[number];
type ServerToolHandler = ToolHandler;

export type CoreToolHandlers = {
  [Name in Exclude<
    CoreToolName,
    "ask_user" | (typeof DOCUMENT_MUTATION_TOOLS)[number]
  >]: ServerToolHandler;
} & { write: (command: DocumentToolCommand, context: ToolHandlerContext) => Promise<unknown> };

function askUser(input: unknown, ctx: RequestToolHandlerContext) {
  return ctx.request(input as QuestionAskPayload);
}

function renderDocumentResult(tool: string) {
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
  function mutation<S extends z.ZodType>(
    name: (typeof DOCUMENT_MUTATION_TOOLS)[number],
    description: string,
    input: S,
    translate: (input: z.output<S>) => Parameters<typeof documentToolCommand>[0],
    resultCommand: (error: ToolExecutionError) => AgentEditResultCommand,
    documentText?: ToolRegistration["documentText"],
  ): ToolRegistration {
    return {
      source: "core",
      definition: { type: "function", name, description, inputSchema: modelToolSchema(input) },
      input,
      execution: {
        type: "server",
        handler: (args: unknown, ctx: ToolHandlerContext) =>
          handlers.write(documentToolCommand(translate(args as z.output<S>)), ctx),
      },
      ...(documentText ? { documentText } : {}),
      historySummary: documentHistorySummary,
      sequential: true,
      documentCommand: true,
      timeoutMs: 30_000,
      formatExecutionError: documentExecutionError(resultCommand),
      renderResult: renderAsText(renderDocumentResult(name)),
    };
  }

  return [
    {
      source: "core",
      definition: {
        type: "function",
        name: "read",
        description: "Read a document or section. Each paragraph has a block hash.",
        inputSchema: modelToolSchema(ReadToolInputSchema),
      },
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
    mutation(
      "edit",
      "Quote oldText and give newText to change a passage. Batch changes to one document in edits; each hash in an in selector names one paragraph.",
      EditToolInputSchema,
      toEditCommand,
      () => "edit",
      editDocumentText,
    ),
    mutation(
      "write",
      "Create or replace a whole document. End path with / to create a folder.",
      WriteFileToolInputSchema,
      toWriteCommand,
      () => "create",
      writeDocumentText,
    ),
    mutation(
      "move",
      "Move or rename whole files or folders. A move can restore a path from Trash. Between mounts the source stays; set copy to keep it on the same mount too.",
      MoveToolInputSchema,
      toMoveCommand,
      () => "move",
    ),
    mutation(
      "delete",
      "Send a file or folder to Trash. Use edit to remove part of a document.",
      DeleteToolInputSchema,
      toDeleteCommand,
      () => "delete",
    ),
    mutation(
      "undo",
      "Undo your latest edit at path, or reverse a specific edit handle. Use the old path for a moved or deleted file.",
      UndoToolInputSchema,
      toUndoCommand,
      (error) =>
        (error.arguments as { edit?: string } | null)?.edit === undefined ? "undo" : "revert",
      undoDocumentText,
    ),
    {
      source: "core",
      definition: {
        type: "function",
        name: "work",
        description:
          "Manage the project's Works and which Work this conversation is in. A Work's handle (`w1`) addresses it for tools.",
        inputSchema: modelToolSchema(WorkCommandSchema),
      },
      input: WorkCommandSchema,
      execution: { type: "server", handler: handlers.work },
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
          "Ask the writer one or more questions in one call. Each question has two or more options; the writer can also answer in their own words or skip a question. An option marked `recommended` is shown to the writer as the one you would pick. Asking ends your turn, and the answers arrive as this tool's result, one entry per question. The writer answers the questions in a call together. Writes do not need approval; the writer can undo them.",
        inputSchema: modelToolSchema(askUserInputSchema),
      },
      input: askUserInputSchema,
      execution: { type: "server", handler: askUser },
      capability: "request",
    },
  ];
}
