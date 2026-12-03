import { z } from "zod";
import { splitDocumentFile } from "../document-address.js";
import { parseEditHandle } from "../ports/write-ordinals.js";
import { type CopySourceFields, copySourceIssues } from "./copy-rules.js";
import { type SelectorCommand, type SelectorFields, selectorIssues } from "./selector-rules.js";

const BLOCK_SELECTOR_JSON_SCHEMA = {
  anyOf: [
    { type: ["string", "integer"] },
    {
      type: "array",
      items: { type: ["string", "integer"] },
      minItems: 2,
      maxItems: 2,
    },
  ],
} as const;

const BlockPositionSchema = z.union([z.string().min(1), z.int().positive()]);

const BLOCK_SELECTOR_DESCRIPTION =
  "A string is a block hash (even if all digits); an integer is a 1-based block number. Or an inclusive [start, end] range of either. Not with `around` or a `#fragment`.";

function blockSelector(description: string) {
  return z
    .union([BlockPositionSchema, z.tuple([BlockPositionSchema, BlockPositionSchema])])
    .meta({ description, modelJsonSchema: BLOCK_SELECTOR_JSON_SCHEMA });
}

const BlockSelectorSchema = blockSelector(BLOCK_SELECTOR_DESCRIPTION);

const FindAroundSchema = z
  .string()
  .min(1)
  .describe("Block hash; search for `find` only near this block. Needs `find`.");

const FindAllSchema = z.boolean().describe("Every match of `find`. Needs `find`.");

const EDIT_HANDLE_MESSAGE = "Expected an edit handle, e.g. e5.";

const READ_FIELDS = {
  before: z
    .string()
    .refine((value) => parseEditHandle(value) !== undefined, EDIT_HANDLE_MESSAGE)
    .optional()
    .describe("With `edits` only: list edits older than this handle."),
  in: BlockSelectorSchema.optional(),
  around: z
    .string()
    .min(1)
    .describe("Block hash to center the read on. Not with `in` or a `#fragment`.")
    .optional(),
  format: z
    .enum(["full", "outline", "edits", "changes"])
    .describe(
      "outline: headings. edits: your edit handles, newest first. changes: draft changes as CriticMarkup. edits and changes do not take in, around or version.",
    )
    .optional(),
};

const WRITE_HANDLE = z
  .string()
  .refine((value) => parseEditHandle(value) !== undefined, EDIT_HANDLE_MESSAGE);
const INVERSE_COUNT = z
  .int()
  .min(1)
  .optional()
  .describe("How many edits to undo, all or nothing. Default 1.");

export const DocumentVersionSchema = z
  .enum(["draft", "live"])
  .describe(
    "Omit for the version your writes change (the document's draft in draft mode; `~/`, scratch and other Works are live). `live` reads the text as the user sees it, without draft changes.",
  );
export type DocumentVersion = z.output<typeof DocumentVersionSchema>;

export const DOCUMENT_NAMES_DESCRIPTION =
  "Documents are named without an extension (`Chapter 13`); code and data files keep theirs (`outline.json`). Two things in one folder can have the same name: a listing shows the later one with `~` and a short id (`Kael` and `Kael~b21c`). A path uses the name shown in the listing, including its `~id` when present.";

const FILE_PATH = z.string().min(1);

const CopySourceSchema = z
  .object({
    path: FILE_PATH.describe("Source document path; append #heading-slug for a section."),
    in: BlockSelectorSchema.optional(),
    version: DocumentVersionSchema.optional(),
  })
  .strict();

const BLOCK_COPY_SOURCE = CopySourceSchema.describe(
  "Copy these blocks instead of `content`. Give exactly one of `content` or `from`.",
).optional();

const EditItemSchema = z.strictObject({
  oldText: z
    .string()
    .min(1)
    .optional()
    .describe("Quote the text to change. Omit for a whole-block edit."),
  newText: z
    .string()
    .optional()
    .describe('Replacement or inserted text. Use "" to remove the target.'),
  in: blockSelector(
    "One hash selects one paragraph; use [first, last] for a passage. With oldText this only limits the search.",
  ).optional(),
  around: z.string().min(1).optional().describe("Block hash to look near. Needs oldText."),
  all: z.boolean().optional().describe("Edit every match of oldText."),
  position: z
    .enum(["before", "after"])
    .optional()
    .describe(
      "Insert beside oldText or a single block named by in. Without either, insert at the start (before) or end (after) of the document or section.",
    ),
  from: CopySourceSchema.optional().describe(
    "Copy blocks instead of supplying newText. Select blocks with in or a #heading-slug in path.",
  ),
});
export type EditItem = z.infer<typeof EditItemSchema>;

function editIssues(file: string, edits: readonly EditItem[], ctx: z.RefinementCtx) {
  for (const [index, item] of edits.entries()) {
    const issue = (message: string, ...path: PropertyKey[]) =>
      ctx.addIssue({ code: "custom", path: ["edits", index, ...path], message });
    const hasFragment = splitDocumentFile(file).fragment !== undefined;
    if ((item.newText === undefined) === (item.from === undefined))
      issue("Give exactly one of newText or from.");
    if (item.around !== undefined && (item.in !== undefined || hasFragment))
      issue("in, around and a #fragment are alternatives, not together.", "around");
    if (item.in !== undefined && hasFragment)
      issue("in and a #fragment are alternatives, not together.", "in");
    if (item.oldText === undefined) {
      if (item.around !== undefined) issue("around needs oldText.", "around");
      if (item.all !== undefined) issue("all needs oldText.", "all");
      if (item.in === undefined && !hasFragment && item.position === undefined)
        issue("Give oldText, in or a #heading-slug in path.");
      if (item.position !== undefined && Array.isArray(item.in))
        issue("For a block insert, select one block with `in`.", "in");
    }
    if (item.position !== undefined && item.newText === "")
      issue("An insert needs non-empty newText.", "newText");
    if (item.from) {
      if (item.oldText !== undefined) issue("from copies whole blocks, not text matches.", "from");
      if (item.from.in !== undefined && splitDocumentFile(item.from.path).fragment !== undefined)
        issue("from.in and a #fragment in from.path are alternatives, not both.", "from", "in");
    }
  }
}

const EDITS = z.array(EditItemSchema).min(1);

const MUTATION_BRANCHES = {
  edit: { description: "Apply a batch of edits.", fields: { edits: EDITS } },
  create: {
    description:
      "Write a document, or create a folder when `path` ends in `/`. A folder takes no `content`.",
    fields: {
      content: z.string().optional(),
    },
  },
  insert: {
    description: "Insert content.",
    fields: {
      content: z.string().min(1).optional(),
      from: BLOCK_COPY_SOURCE,
      after: z.string().min(1).optional().describe("Block hash to insert after. Not with `find`."),
      before: z
        .string()
        .min(1)
        .optional()
        .describe("Block hash to insert before. Not with `find`."),
      find: z.string().min(1).optional().describe("Exact text to insert right after."),
      in: blockSelector(`${BLOCK_SELECTOR_DESCRIPTION} Needs \`find\`.`).optional(),
      around: FindAroundSchema.optional(),
      all: FindAllSchema.optional(),
    },
  },
  replace: {
    description: "Replace blocks selected by in, or the exact text find.",
    fields: {
      content: z.string().optional(),
      from: BLOCK_COPY_SOURCE,
      in: BlockSelectorSchema.optional(),
      find: z
        .string()
        .min(1)
        .optional()
        .describe("Exact text to replace; an empty `content` removes it."),
      around: FindAroundSchema.optional(),
      all: FindAllSchema.optional(),
    },
  },
  remove: {
    description:
      "Remove the blocks selected by `in` or a `#heading-slug` in `path`; to delete the whole document, use `delete`.",
    fields: { in: BlockSelectorSchema.optional() },
  },
  undo: {
    description:
      "Undo count edits (default 1) to this document, newest first. The requested count is all or nothing, but each selected edit reverses every content part that still applies. Creation, move, and delete are edits too; name a moved or deleted document by its old path. To redo an edit, write it again. In draft mode the undo waits for review, as your writes do.",
    fields: { count: INVERSE_COUNT },
  },
  revert: {
    description:
      'Make a new edit reversing an earlier edit, named by handle from read(format: "edits") or a write result. Parts edited since stay. In draft mode it waits for review.',
    fields: { edit: WRITE_HANDLE },
  },
} as const;

type TargetKey = "file" | "path";

function addSelectorIssues(
  ctx: z.RefinementCtx,
  command: SelectorCommand,
  value: SelectorFields & Record<TargetKey, string | undefined>,
  targetKey: TargetKey,
): void {
  for (const issue of selectorIssues(command, value, value[targetKey] ?? "")) {
    const path =
      issue.field === "arguments" ? [] : [issue.field === "target" ? targetKey : issue.field];
    ctx.addIssue({ code: "custom", path, message: issue.message, input: value });
  }
}

function readInput<Target extends z.ZodRawShape>(target: Target, targetKey: TargetKey) {
  return z
    .object({ ...target, ...READ_FIELDS })
    .strict()
    .superRefine((value, ctx) => {
      addSelectorIssues(ctx, "read", value as Parameters<typeof addSelectorIssues>[2], targetKey);
      const fields = value as {
        format?: string;
        in?: unknown;
        around?: string;
        version?: string;
        before?: string;
      };
      if (fields.format === "edits" || fields.format === "changes") {
        for (const field of ["in", "around", "version"] as const)
          if (fields[field] !== undefined)
            ctx.addIssue({
              code: "custom",
              path: [field],
              message: `${fields.format} is not available with in, around or version`,
            });
      }
      if (fields.format !== "edits" && fields.before !== undefined)
        ctx.addIssue({ code: "custom", path: ["before"], message: "before pages edits only" });
    });
}

function branch<Target extends z.ZodRawShape, Fields extends z.ZodRawShape, Command extends string>(
  command: Command,
  target: Target,
  spec: { description: string; fields: Fields },
) {
  return z
    .object({ command: z.literal(command), ...target, ...spec.fields })
    .strict()
    .describe(spec.description);
}

function mutationBranches<Target extends z.ZodRawShape>(target: Target) {
  const of = <Command extends keyof typeof MUTATION_BRANCHES>(command: Command) =>
    branch(command, target, {
      description: MUTATION_BRANCHES[command].description,
      fields: MUTATION_BRANCHES[command].fields as (typeof MUTATION_BRANCHES)[Command]["fields"],
    });
  return [
    of("create"),
    of("insert"),
    of("replace"),
    of("remove"),
    of("undo"),
    of("revert"),
  ] as const;
}

function refineMutation(value: unknown, ctx: z.RefinementCtx, targetKey: TargetKey): void {
  const fields = value as Parameters<typeof addSelectorIssues>[2] & { command: string };
  const command = fields.command;
  if (command === "edit") {
    const { edits } = value as { edits: EditItem[] };
    editIssues(fields[targetKey] ?? "", edits, ctx);
  }
  if (command === "insert" || command === "replace" || command === "remove") {
    addSelectorIssues(ctx, command, fields, targetKey);
  }
  if (command === "insert" || command === "replace") {
    for (const issue of copySourceIssues(command, fields as CopySourceFields)) {
      ctx.addIssue({ code: "custom", path: issue.path, message: issue.message, input: value });
    }
  }
}

const ENGINE_TARGET = {
  file: z.string().describe("Document path."),
  documentId: z.string().optional(),
  tool_use_id: z.string().optional(),
};

const READ_TARGET = {
  path: z
    .string()
    .min(1)
    .describe(
      "Document path, e.g. `manuscript/Chapter 1`. Append `#heading-slug` for one section. " +
        DOCUMENT_NAMES_DESCRIPTION,
    ),
  version: DocumentVersionSchema.optional(),
};
export const ReadCommandSchema = readInput(ENGINE_TARGET, "file");
export const WriteCommandSchema = z
  .discriminatedUnion("command", [
    branch("edit", ENGINE_TARGET, MUTATION_BRANCHES.edit),
    ...mutationBranches(ENGINE_TARGET),
  ])
  .superRefine((value, ctx) => refineMutation(value, ctx, "file"));

function record(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

function aliases(input: unknown, names: Record<string, string>): unknown {
  if (!record(input)) return input;
  const fields = { ...input };
  for (const [alias, name] of Object.entries(names)) {
    if (!(name in fields) && alias in fields) fields[name] = fields[alias];
    delete fields[alias];
  }
  return fields;
}

const PATH_ALIASES = { file_path: "path" };
const EDIT_ALIASES = { old_string: "oldText", new_string: "newText", replace_all: "all" };

function preprocessEdit(input: unknown): unknown {
  const value = aliases(input, PATH_ALIASES);
  if (!record(value)) return value;
  let { edits } = value;
  if (
    edits === undefined &&
    ["oldText", "newText", "old_string", "new_string"].some((key) => key in value)
  ) {
    const fields = [
      "oldText",
      "newText",
      "in",
      "around",
      "all",
      "position",
      "from",
      ...Object.keys(EDIT_ALIASES),
    ];
    edits = Object.fromEntries(
      fields.filter((key) => key in value).map((key) => [key, value[key]]),
    );
    for (const key of fields) delete value[key];
  }
  if (typeof edits === "string") {
    try {
      edits = JSON.parse(edits);
    } catch {
      return value;
    }
  }
  if (record(edits)) edits = [edits];
  if (Array.isArray(edits))
    edits = edits.map((raw) => {
      return aliases(raw, EDIT_ALIASES);
    });
  return { ...value, edits };
}

export const ReadToolInputSchema = z.preprocess(
  (value) => aliases(value, PATH_ALIASES),
  readInput(READ_TARGET, "path"),
);
export const EditToolInputSchema = z.preprocess(
  preprocessEdit,
  z
    .strictObject({
      path: FILE_PATH.describe("Document path; append #heading-slug for one section."),
      edits: EDITS,
    })
    .superRefine(({ path, edits }, ctx) => editIssues(path, edits, ctx)),
);
export const WriteFileToolInputSchema = z.preprocess(
  (value) => aliases(value, PATH_ALIASES),
  z
    .strictObject({
      path: FILE_PATH.describe("Use the path shown in ls, including any ~id."),
      content: z
        .string()
        .optional()
        .describe("Whole document text. Omit only to create a folder, with / at the end of path."),
    })
    .superRefine(({ path, content }, ctx) => {
      if (path.endsWith("/") === (content !== undefined))
        ctx.addIssue({
          code: "custom",
          path: ["content"],
          message: path.endsWith("/")
            ? "Folders do not take content."
            : "Give the whole document as content.",
        });
      if (splitDocumentFile(path).fragment !== undefined)
        ctx.addIssue({
          code: "custom",
          path: ["path"],
          message: "write takes a whole path, not a #fragment.",
        });
    }),
);

export const MoveToolInputSchema = z.preprocess(
  (value) => aliases(value, { source: "from", destination: "to" }),
  z
    .strictObject({
      from: z
        .union([FILE_PATH, z.array(FILE_PATH).min(1)])
        .describe("Source path or paths as shown by ls. A folder ends in /."),
      to: FILE_PATH.describe(
        "Destination path. End with / for a folder; an existing folder keeps the source name.",
      ),
      copy: z.boolean().optional().describe("Copy instead of moving."),
      position: z.enum(["start", "end"]).optional().describe("Place first or last among siblings."),
      before: FILE_PATH.optional().describe("Place immediately before this sibling."),
      after: FILE_PATH.optional().describe("Place immediately after this sibling."),
    })
    .superRefine(({ from, to, position, before, after }, ctx) => {
      if ([position, before, after].filter((field) => field !== undefined).length > 1)
        ctx.addIssue({
          code: "custom",
          path: ["position"],
          message: "Give only one of position, before or after.",
        });
      for (const [key, paths] of [
        ["from", Array.isArray(from) ? from : [from]],
        ["to", [to]],
        ["before", [before]],
        ["after", [after]],
      ] as const)
        if (paths.some((path) => path && splitDocumentFile(path).fragment !== undefined))
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: "move takes whole paths, not a #fragment.",
          });
      if (Array.isArray(from) && !to.endsWith("/"))
        ctx.addIssue({
          code: "custom",
          path: ["to"],
          message: "When moving several paths, end to with /.",
        });
    }),
);

export const DeleteToolInputSchema = z.preprocess(
  (value) => aliases(value, PATH_ALIASES),
  z.strictObject({
    path: FILE_PATH.refine(
      (path) => splitDocumentFile(path).fragment === undefined,
      "delete takes a whole path, not a #fragment.",
    ),
  }),
);
export const UndoToolInputSchema = z
  .strictObject({
    path: FILE_PATH,
    count: INVERSE_COUNT,
    edit: WRITE_HANDLE.optional().describe(
      "Reverse this handle instead of undoing the latest edit.",
    ),
  })
  .refine(({ count, edit }) => count === undefined || edit === undefined, {
    path: ["edit"],
    message: "Give count or edit, not both.",
  });

export type ReadCommand = z.infer<typeof ReadCommandSchema>;
export type WriteCommand = z.infer<typeof WriteCommandSchema>;
export type WriteCommandName = WriteCommand["command"];
export type ReadToolInput = z.infer<typeof ReadToolInputSchema>;
export type EditToolInput = z.infer<typeof EditToolInputSchema>;
export type WriteFileToolInput = z.infer<typeof WriteFileToolInputSchema>;
export type MoveToolInput = z.infer<typeof MoveToolInputSchema>;
export type DeleteToolInput = z.infer<typeof DeleteToolInputSchema>;
export type UndoToolInput = z.infer<typeof UndoToolInputSchema>;

type NamespaceCommand =
  | {
      command: "move";
      path: string;
      from: { path: string; paths?: never } | { paths: string[]; path?: never };
      copy?: boolean;
      position?:
        | { kind: "start" }
        | { kind: "end" }
        | { kind: "before" | "after"; sibling: string };
    }
  | { command: "delete"; path: string };
export type NamespaceCommandName = NamespaceCommand["command"];
export type DocumentCommandName =
  | "read"
  | WriteCommandName
  | NamespaceCommandName
  | "copy"
  | "restore";

export function toReadCommand({ path, version, ...fields }: ReadToolInput): ReadCommand {
  return { file: path, ...fields };
}

export function toEditCommand({
  path,
  edits,
}: EditToolInput): Extract<WriteCommand, { command: "edit" }> {
  return { command: "edit", file: path, edits };
}

export function toWriteCommand({
  path,
  content,
}: WriteFileToolInput): Extract<WriteCommand, { command: "create" }> {
  return { command: "create", file: path, content };
}

export function toMoveCommand({
  from,
  to,
  copy,
  position,
  before,
  after,
}: MoveToolInput): Extract<NamespaceCommand, { command: "move" }> {
  return {
    command: "move",
    path: to,
    from: typeof from === "string" ? { path: from } : { paths: from },
    ...(copy === undefined ? {} : { copy }),
    position:
      before !== undefined
        ? { kind: "before", sibling: before }
        : after !== undefined
          ? { kind: "after", sibling: after }
          : position === undefined
            ? undefined
            : { kind: position },
  };
}

export function toDeleteCommand({
  path,
}: DeleteToolInput): Extract<NamespaceCommand, { command: "delete" }> {
  return { command: "delete", path };
}

export function toUndoCommand({
  path,
  count,
  edit,
}: UndoToolInput): Extract<WriteCommand, { command: "undo" | "revert" }> {
  return edit === undefined
    ? { command: "undo", file: path, count }
    : { command: "revert", file: path, edit };
}

type PathCommand<T> = T extends { file: string } ? Omit<T, "file"> & { path: string } : T;
type TranslatedCommand = ReturnType<
  | typeof toEditCommand
  | typeof toWriteCommand
  | typeof toMoveCommand
  | typeof toDeleteCommand
  | typeof toUndoCommand
>;
export type DocumentToolCommand = PathCommand<TranslatedCommand>;

export function documentToolCommand(command: TranslatedCommand): DocumentToolCommand {
  if (!("file" in command)) return command;
  const { file: path, ...fields } = command;
  return { ...fields, path };
}

export function commandName(input: unknown): Exclude<DocumentCommandName, "read"> | undefined {
  return record(input) && input.command === "edit" ? "edit" : writeCommandName(input);
}

export function writeCommandName(
  input: unknown,
): Exclude<DocumentCommandName, "read" | "edit"> | undefined {
  if (!record(input)) return undefined;
  switch (input.command) {
    case "create":
    case "copy":
    case "insert":
    case "replace":
    case "remove":
    case "undo":
    case "revert":
    case "move":
    case "delete":
    case "restore":
      return input.command;
    default:
      return undefined;
  }
}
