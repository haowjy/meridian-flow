import {
  type AgentEditResultCommand,
  type AgentEditResultV1,
  applyToolInputAliases,
  DeleteToolInputSchema,
  type DocumentToolCommand,
  DocumentVersionSchema,
  type DocumentView,
  editToolInputSchema,
  MoveToolInputSchema,
  modelResult,
  readToolInputSchema,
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
  INVALID_WORK_NAME,
  normalizeWorkGoal,
  normalizeWorkName,
  normalizeWorkStatus,
} from "@meridian/contracts/works";
import { z } from "zod";
import { DEFAULT_SANDBOX_TASK_POLICY } from "../sandbox/task-policy.js";
import { renderBashResult, renderBashTaskResult } from "./bash-result.js";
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

export const DraftRefSchema = z.preprocess(
  (value) => (typeof value === "number" ? String(value) : value),
  z.string().trim().min(1),
);

const WORK_FIELDS = {
  list: { optional: ["archived", "verbose"] },
  show: { required: ["work"], optional: ["verbose"] },
  create: { required: ["name"], optional: ["goal"], note: "does not switch this chat" },
  update: { required: ["work"], optional: ["name", "goal", "status"] },
  archive: { required: ["work"], note: "chats continue; blocks switching to it" },
  unarchive: { required: ["work"] },
  delete: { required: ["work"], note: "with chats and files" },
  switch: { optional: ["work"], note: 'omit or "none" to leave the Work; lands on Auto-apply' },
  write_into: {
    required: ["target"],
    note: '"auto" (Auto-apply), "new" (new draft), or a draft number/name',
  },
  drafts: { optional: [], note: "list drafts in the current Work" },
} as const;

const workCommands = Object.entries(WORK_FIELDS);
const workCommandDescription = workCommands
  .map(([command, fields]) => {
    const required =
      "required" in fields ? fields.required.filter((field) => field !== "work") : [];
    const optional =
      "optional" in fields && fields.optional.length > 0 ? [`[${fields.optional.join(", ")}]`] : [];
    const note = "note" in fields ? [`(${fields.note})`] : [];
    return [command, ...required, ...optional, ...note].join(" ");
  })
  .join("; ");
const commandsRequiringWork = workCommands
  .filter(([, fields]) => "required" in fields && fields.required.some((field) => field === "work"))
  .map(([command]) => command);

const WorkInputSchema = z.strictObject({
  command: z
    .enum(Object.keys(WORK_FIELDS) as (keyof typeof WORK_FIELDS)[])
    .describe(`${workCommandDescription}. Brackets = optional.`),
  work: WorkRefSchema.nullable()
    .optional()
    .describe(`Work handle, e.g. "w3". Required for ${commandsRequiringWork.join(", ")}.`),
  name: WorkNameSchema.optional(),
  goal: WorkGoalSchema.optional().describe("Update: omit to keep, null or blank to clear."),
  status: WorkStatusSchema.optional().describe(
    "E.g. Drafting, Blocked, Done. Omit to keep; null or blank clears.",
  ),
  target: DraftRefSchema.optional().describe(
    'Write target for this chat: "auto" (Auto-apply), "new" (new draft), draft number (e.g. "2" or "Draft 2"), or unique draft name. Required for write_into.',
  ),
  archived: z.boolean().optional().describe("List archived instead of active."),
  verbose: z.boolean().optional().describe("Add dates."),
});

type WorkInput = z.output<typeof WorkInputSchema>;
type WorkFields = Omit<WorkInput, "command">;
type FieldNames<T, Key extends PropertyKey> =
  T extends Record<Key, readonly (infer Field)[]> ? Extract<Field, keyof WorkFields> : never;

export type WorkCommand = {
  [Command in WorkInput["command"]]: { command: Command } & {
    [Field in FieldNames<(typeof WORK_FIELDS)[Command], "required">]-?: NonNullable<
      WorkFields[Field]
    >;
  } & Pick<WorkFields, FieldNames<(typeof WORK_FIELDS)[Command], "optional">>;
}[WorkInput["command"]];

export const WorkCommandSchema = WorkInputSchema.superRefine(({ command, ...args }, ctx) => {
  const fields: {
    required?: readonly (keyof WorkFields)[];
    optional?: readonly (keyof WorkFields)[];
  } = WORK_FIELDS[command];
  const { required = [], optional = [] } = fields;
  for (const field of required) {
    if (args[field] == null) {
      ctx.addIssue({ code: "custom", path: [field], message: `required for ${command}` });
    }
  }
  for (const field of Object.keys(args) as (keyof WorkFields)[]) {
    if (!required.includes(field) && !optional.includes(field)) {
      ctx.addIssue({ code: "custom", path: [field], message: `not accepted for ${command}` });
    }
  }
}).transform((value) => value as WorkCommand);

const optionalScopePath = (description?: string) => {
  const base = z.string().transform((value) => value.trim() || undefined);
  return (description ? base.describe(description) : base).optional();
};

const LsToolInputSchema = z.preprocess(
  (value) => applyToolInputAliases(value, { dir_path: "path", pattern: "glob" }),
  z
    .object({
      path: optionalScopePath("Folder path, e.g. `chapters/`; omit to list all available roots."),
      glob: z.string().min(1).describe("Only paths matching this glob.").optional(),
      verbose: z.boolean().describe("Add each file's size and when it was last edited.").optional(),
      version: DocumentVersionSchema.optional(),
    })
    .strict(),
);
export type LsToolInput = z.output<typeof LsToolInputSchema>;

const grepToolInputSchema = (view: DocumentView) =>
  z.preprocess(
    (value) =>
      applyToolInputAliases(value, {
        dir_path: "path",
        "-i": "ignoreCase",
        output_mode: "outputMode",
        head_limit: "limit",
      }),
    z
      .object({
        pattern: z
          .string()
          .min(1)
          .max(512)
          .describe(
            "RE2 regex (no lookaround or backreferences). Matches lines as `read` shows them; skips link destinations.",
          ),
        path: optionalScopePath("Path to search under, e.g. chapters/, characters/ or a document."),
        glob: z
          .string()
          .min(1)
          .describe(
            "Only paths below the source folder matching this glob, e.g. lore/** or *chapter-0*.",
          )
          .optional(),
        outputMode: z
          .enum(["content", "files_with_matches", "count"])
          .describe(view.descriptions.grepOutputMode)
          .optional(),
        ignoreCase: z.boolean().describe("Ignore case.").optional(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .describe("Max files returned (default 50).")
          .optional(),
        verbose: z.boolean().describe("Show each matching block in full.").optional(),
        version: DocumentVersionSchema.optional(),
      })
      .strict(),
  );
export type GrepToolInput = z.output<ReturnType<typeof grepToolInputSchema>>;

const commentText = z.string().trim().min(1);
const CommentToolInputSchema = z
  .object({
    action: z.enum(["list", "read", "add", "reply", "resolve", "reopen", "delete"]),
    path: optionalScopePath(),
    passage: z
      .string()
      .max(64 * 1024)
      .optional(),
    body: commentText.max(64 * 1024).optional(),
    tags: z.array(commentText.max(128)).max(50).optional(),
    status: z.enum(["open", "resolved", "all"]).optional(),
  })
  .strict();
export type CommentToolInput = z.output<typeof CommentToolInputSchema>;

const MiniBashToolInputSchema = z.strictObject({
  command: z.string().min(1).describe("Shell command line, run from the active Space's root."),
  timeoutMs: z
    .number()
    .int()
    .positive()
    .max(30_000)
    .optional()
    .describe("Wall-clock limit in ms (max 30000); default 15000."),
});

const SandboxBashToolInputSchema = z.strictObject({
  command: z.string().min(1).describe("Shell command line, run from the active Space's root."),
  timeoutMs: z
    .number()
    .int()
    .positive()
    .max(DEFAULT_SANDBOX_TASK_POLICY.maxSyncWaitMs)
    .optional()
    .describe(
      `Sync wait threshold in ms before auto-detaching to background (max ${DEFAULT_SANDBOX_TASK_POLICY.maxSyncWaitMs}); default ${DEFAULT_SANDBOX_TASK_POLICY.detachAfterMs}.`,
    ),
  background: z
    .boolean()
    .optional()
    .describe("Detach immediately and return a taskId without waiting."),
  monitor: z
    .boolean()
    .optional()
    .describe(
      "Wake this chat on periodic check-ins and completion (default true). Set false for long-running servers that do not need check-ins.",
    ),
});

const BashTaskToolInputSchema = z.strictObject({
  taskId: z.string().min(1).describe("Background bash task ID returned by bash."),
  action: z
    .enum(["status", "wait", "stop", "unmonitor", "monitor"])
    .describe("status, wait, stop, unmonitor (suppress check-ins/wakes), or monitor."),
  waitMs: z
    .number()
    .int()
    .positive()
    .max(DEFAULT_SANDBOX_TASK_POLICY.maxSyncWaitMs)
    .optional()
    .describe(
      `Max wait duration in ms for action="wait" (max ${DEFAULT_SANDBOX_TASK_POLICY.maxSyncWaitMs}); default ${DEFAULT_SANDBOX_TASK_POLICY.detachAfterMs}.`,
    ),
});

const MINI_BASH_DESCRIPTION =
  "Run a command in mini-bash, a shell over the project's files. No network, Python or Node; /tmp is cleared after each call.";

const SANDBOX_BASH_DESCRIPTION =
  "Run a command in a Linux sandbox (fresh after an idle period: Space files sync back in automatically, anything else installed or written outside Space is gone). Preinstalled: python3 with uv venv (/opt/py: beautifulsoup4, brotli, ebooklib, fonttools/pyftsubset, mammoth, mutagen, pandas, pillow, piper-tts, pronouncing, pypdf, python-docx, pyyaml, rapidfuzz, textstat — add packages via `uv pip install` or `uv run --with`), node, pandoc, typst, epubcheck (EPUB validator), gs (Ghostscript + print ICC profiles in /usr/share/color/icc), qpdf, poppler-utils (pdftoppm, pdffonts, pdftotext, pdfinfo, pdfunite), rsvg-convert, magick (ImageMagick 7), ffmpeg, dot, harper-cli (grammar/spellcheck for Markdown or text: `harper-cli lint --format compact --dialect uk FILE`; us/uk/ca/au), hunspell (en_US/GB/CA/AU), large US/UK word lists in /usr/share/dict, wn (WordNet dictionary/thesaurus; its exit code is the sense count, not an error) + mythes-en-us (/usr/share/mythes), book/CJK/mono fonts (EB Garamond 12, Linux Libertine O, Vollkorn, Liberation, Inter, JetBrains Mono, Noto CJK/Emoji — see `typst fonts`), piper (voice at `$PIPER_VOICE`; slower higher-quality speech via `uv run --with kokoro-onnx`, ~115 MB download), sqlite3, file, rg, jq, zip/unzip, git, curl. Keep scratch/build files in /tmp; edits to Space files sync automatically (text via Loro Markdown merge, binaries to Space storage). Long commands auto-detach to background and return a taskId you can manage with bash_task.";

const BASH_TASK_DESCRIPTION =
  "Inspect, wait on, stop, or toggle monitoring for a background bash task.";

const READ_ONLY_WORK_COMMANDS: ReadonlySet<string> = new Set(["list", "show"]);
const READ_ONLY_COMMENT_ACTIONS: ReadonlySet<string> = new Set(["list", "read"]);

export const CORE_TOOL_NAMES = [
  "read",
  ...DOCUMENT_MUTATION_TOOLS,
  "work",
  "comment",
  "ls",
  "grep",
  "bash",
  "ask_user",
] as const;

export type CoreToolName = (typeof CORE_TOOL_NAMES)[number];
type ServerToolHandler = ToolHandler;

export type CoreToolHandlers = {
  [Name in Exclude<
    CoreToolName,
    "ask_user" | (typeof DOCUMENT_MUTATION_TOOLS)[number]
  >]: ServerToolHandler;
} & {
  write: (command: DocumentToolCommand, context: ToolHandlerContext) => Promise<unknown>;
  bash_task?: ServerToolHandler;
};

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

export interface CreateCoreToolRegistrationsOptions {
  hasRealSandbox?: (writerId: string) => Promise<boolean> | boolean;
}

export function createCoreToolRegistrations(
  view: DocumentView,
  handlers: CoreToolHandlers,
  options?: CreateCoreToolRegistrationsOptions,
): ToolRegistration[] {
  const miniBashDefinition = {
    type: "function" as const,
    name: "bash",
    description: MINI_BASH_DESCRIPTION,
    inputSchema: modelToolSchema(MiniBashToolInputSchema),
  };
  const sandboxBashDefinition = {
    type: "function" as const,
    name: "bash",
    description: SANDBOX_BASH_DESCRIPTION,
    inputSchema: modelToolSchema(SandboxBashToolInputSchema),
  };
  const bashTaskDefinition = {
    type: "function" as const,
    name: "bash_task",
    description: BASH_TASK_DESCRIPTION,
    inputSchema: modelToolSchema(BashTaskToolInputSchema),
  };
  const hasRealSandbox = options?.hasRealSandbox;
  const readInput = readToolInputSchema(view.descriptions);
  const editInput = editToolInputSchema(view.descriptions);
  const grepInput = grepToolInputSchema(view);
  function mutation<S extends z.ZodType>(
    name: (typeof DOCUMENT_MUTATION_TOOLS)[number],
    description: string,
    input: S,
    translate: (input: z.output<S>) => DocumentToolCommand,
    resultCommand: (error: ToolExecutionError) => AgentEditResultCommand,
    documentText?: ToolRegistration["documentText"],
  ): ToolRegistration {
    return {
      source: "core",
      definition: { type: "function", name, description, inputSchema: modelToolSchema(input) },
      mcp: { offered: true },
      input,
      execution: {
        type: "server",
        handler: (args: unknown, ctx: ToolHandlerContext) =>
          handlers.write(translate(args as z.output<S>), ctx),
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
        description: view.descriptions.read,
        inputSchema: modelToolSchema(readInput),
      },
      mcp: { offered: true, readOnly: true },
      input: readInput,
      execution: { type: "server", handler: handlers.read },
      documentText: readDocumentText,
      historySummary: documentHistorySummary,
      sequential: true,
      timeoutMs: 30_000,
      formatExecutionError: documentExecutionError(() => "read"),
      renderResult: renderReadResult,
    },
    mutation(
      "edit",
      view.descriptions.edit,
      editInput,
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
      "Move or rename whole files or folders, or restore a path from Trash. Between file lists (for example, Scratch to Space files, or another Space to `~/spaces/me/`), this copies and keeps the original. Within one list, set copy: true only if you want to keep the original.",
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
          "Manage this Space's Works, drafts, and this chat's write target. In a chat, switch and write_into change where this chat writes; the result says when that applies.",
        inputSchema: modelToolSchema(WorkCommandSchema),
      },
      mcp: {
        offered: true,
        readOnly: (args) =>
          typeof args.command === "string" && READ_ONLY_WORK_COMMANDS.has(args.command),
      },
      input: WorkCommandSchema,
      execution: { type: "server", handler: handlers.work },
      historySummary: workHistorySummary,
      sequential: true,
      // No timeout: a timed-out call returns before its placement settles, and the loop would
      // run the rest of the batch on the old target. The handler is short DB work only.
      renderResult: renderAsText(renderWorkResult),
    },
    {
      source: "core",
      definition: {
        type: "function",
        name: "ls",
        description: "List files and folders.",
        inputSchema: modelToolSchema(LsToolInputSchema),
      },
      mcp: { offered: true, readOnly: true },
      input: LsToolInputSchema,
      execution: { type: "server", handler: handlers.ls },
      timeoutMs: 30_000,
      renderResult: renderAsText(renderLsResult),
    },
    {
      source: "core",
      definition: {
        type: "function",
        name: "grep",
        description:
          "Search document text and .context notes. Skips .comments/ and other dot entries.",
        inputSchema: modelToolSchema(grepInput),
      },
      mcp: { offered: true, readOnly: true },
      input: grepInput,
      execution: { type: "server", handler: handlers.grep },
      documentText: grepDocumentText,
      timeoutMs: 30_000,
      renderResult: renderAsText((value, input) => renderGrepResult(value, input)),
    },
    {
      source: "core",
      definition: {
        type: "function",
        name: "comment",
        description:
          "List or manage margin writing comments (.comments/) — for review feedback, questions, or discussions to reply to and resolve. For list and add, path names the chapter (omit it to list the Space). For other actions, path is the .comments/ file. Add can quote a passage; omit passage to comment on the whole chapter.",
        inputSchema: modelToolSchema(CommentToolInputSchema),
      },
      mcp: {
        offered: true,
        readOnly: (args) =>
          typeof args.action === "string" && READ_ONLY_COMMENT_ACTIONS.has(args.action),
      },
      input: CommentToolInputSchema,
      execution: { type: "server", handler: handlers.comment },
      sequential: true,
      timeoutMs: 30_000,
    },
    {
      source: "core",
      definition: miniBashDefinition,
      ...(hasRealSandbox
        ? {
            definitionForUser: async (writerId: string) =>
              (await hasRealSandbox(writerId)) ? sandboxBashDefinition : miniBashDefinition,
          }
        : {}),
      mcp: { offered: true },
      input: hasRealSandbox ? SandboxBashToolInputSchema : MiniBashToolInputSchema,
      execution: { type: "server", handler: handlers.bash },
      sequential: true,
      timeoutMs: hasRealSandbox ? DEFAULT_SANDBOX_TASK_POLICY.maxSyncWaitMs + 30_000 : 35_000,
      renderResult: renderAsText(renderBashResult),
    },
    ...(hasRealSandbox && handlers.bash_task
      ? [
          {
            source: "core" as const,
            definition: bashTaskDefinition,
            definitionForUser: async (writerId: string) =>
              (await hasRealSandbox(writerId)) ? bashTaskDefinition : null,
            // bash detaches long commands over MCP too and its description points here.
            mcp: {
              offered: true,
              readOnly: (args: { action?: unknown }) =>
                args.action === "status" || args.action === "wait",
            },
            input: BashTaskToolInputSchema,
            execution: { type: "server" as const, handler: handlers.bash_task },
            sequential: true,
            timeoutMs: DEFAULT_SANDBOX_TASK_POLICY.maxSyncWaitMs + 15_000,
            renderResult: renderAsText(renderBashTaskResult),
          },
        ]
      : []),
    {
      // ask_user suspends a run mid-process, which MCP clients can't resume, so it is not offered on MCP.
      source: "core",
      definition: {
        type: "function",
        name: "ask_user",
        description:
          "Ask the writer questions. Ends your turn; answers return together as this tool's result. The writer can choose an option, type an answer, or skip. Mark your pick with `recommended`. Writes do not need approval; the writer can undo them.",
        inputSchema: modelToolSchema(askUserInputSchema),
      },
      input: askUserInputSchema,
      execution: { type: "server", handler: askUser },
      capability: "request",
    },
  ];
}
