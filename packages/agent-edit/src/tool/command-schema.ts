import { z } from "zod";
import { splitDocumentFile } from "../document-address.js";
import { parseEditHandle } from "../ports/write-ordinals.js";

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

const HashSchema = z.preprocess(
  (value) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? String(value) : value,
  z.string().min(1),
);

function hashSelector(description: string) {
  return z.union([HashSchema, z.tuple([HashSchema, HashSchema])]).describe(description);
}

const CopySourceSchema = z
  .object({
    path: FILE_PATH.describe("Source document path; append #heading-slug for a section."),
    in: hashSelector(
      "Block hash or inclusive [firstHash, lastHash]. Quote hashes, even when all digits.",
    ).optional(),
    version: DocumentVersionSchema.optional(),
  })
  .strict();

const EditItemSchema = z.strictObject({
  oldText: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Quote the text to replace or remove, across paragraphs if needed. Omit for block inserts or a whole section named in path.",
    ),
  newText: z
    .string()
    .optional()
    .describe('Replacement or inserted text. Use "" to remove the target.'),
  in: hashSelector(
    "Block hash (quoted). Narrows the oldText search or anchors an insert with position. Use [firstHash, lastHash] to search a range.",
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
    "Copy blocks with position instead of supplying newText. Select source blocks with from.in or from.path#heading-slug.",
  ),
});
export type EditItem = z.infer<typeof EditItemSchema>;

function editIssues(file: string, edits: readonly EditItem[], ctx: z.RefinementCtx) {
  const hasFragment = splitDocumentFile(file).fragment !== undefined;
  for (const [index, item] of edits.entries()) {
    const issue = (message: string, ...path: PropertyKey[]) =>
      ctx.addIssue({ code: "custom", path: ["edits", index, ...path], message });
    if ((item.newText === undefined) === (item.from === undefined))
      issue("Give exactly one of newText or from.");
    if (item.around !== undefined && (item.in !== undefined || hasFragment))
      issue("in, around and a #fragment are alternatives, not together.", "around");
    if (item.in !== undefined && hasFragment)
      issue("in and a #fragment are alternatives, not together.", "in");
    if (item.oldText === undefined) {
      if (item.around !== undefined) issue("around needs oldText.", "around");
      if (item.all !== undefined) issue("all needs oldText.", "all");
      if (item.position === undefined) {
        if (item.from !== undefined)
          issue('To copy blocks, add position: "before" or "after".', "position");
        else if (item.in !== undefined)
          issue(
            'Quote the text to replace or remove in oldText, or add position: "before" or "after" to insert beside the block.',
            "in",
          );
        else if (!hasFragment)
          issue(
            "Quote the text to replace or remove in oldText, add position to insert, or use path#heading-slug to change a whole section.",
          );
      }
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

function readInput<Target extends { path: z.ZodString } & z.ZodRawShape>(target: Target) {
  return z
    .object({ ...target, ...READ_FIELDS })
    .strict()
    .superRefine((value, ctx) => {
      const fields = value as {
        path: string;
        format?: string;
        in?: unknown;
        around?: string;
        version?: string;
        before?: string;
      };
      const fragment = splitDocumentFile(fields.path).fragment !== undefined;
      if (
        Number(fragment) + Number(fields.in !== undefined) + Number(fields.around !== undefined) >
        1
      )
        ctx.addIssue({
          code: "custom",
          path: [fragment && fields.in !== undefined ? "in" : "around"],
          message: "in, around and a #fragment are alternatives, not together",
        });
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

const ENGINE_TARGET = {
  path: z.string().describe("Document path."),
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
export const ReadCommandSchema = readInput(ENGINE_TARGET);
export const WriteCommandSchema = z
  .discriminatedUnion("command", [
    z.strictObject({ ...ENGINE_TARGET, command: z.literal("edit"), edits: EDITS }),
    z.strictObject({
      ...ENGINE_TARGET,
      command: z.literal("create"),
      content: z.string().optional(),
    }),
    z.strictObject({ ...ENGINE_TARGET, command: z.literal("undo"), count: INVERSE_COUNT }),
    z.strictObject({ ...ENGINE_TARGET, command: z.literal("revert"), edit: WRITE_HANDLE }),
  ])
  .superRefine((value, ctx) => {
    if (value.command === "edit") editIssues(value.path, value.edits, ctx);
  });

function record(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

export function applyToolInputAliases(input: unknown, names: Record<string, string>): unknown {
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
  const value = applyToolInputAliases(input, PATH_ALIASES);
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
      return applyToolInputAliases(raw, EDIT_ALIASES);
    });
  return { ...value, edits };
}

export const ReadToolInputSchema = z.preprocess(
  (value) => applyToolInputAliases(value, PATH_ALIASES),
  readInput(READ_TARGET),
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
  (value) => applyToolInputAliases(value, PATH_ALIASES),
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
  (value) => applyToolInputAliases(value, { source: "from", destination: "to" }),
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
  (value) => applyToolInputAliases(value, PATH_ALIASES),
  z.strictObject({
    path: FILE_PATH.refine(
      (path) => splitDocumentFile(path).fragment === undefined,
      "delete takes a whole path, not a #fragment.",
    ),
  }),
);
export const UndoToolInputSchema = z.preprocess(
  (value) => applyToolInputAliases(value, PATH_ALIASES),
  z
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
    }),
);

export type ReadCommand = z.infer<typeof ReadCommandSchema>;
export type WriteCommand = z.infer<typeof WriteCommandSchema>;
export type WriteCommandName = WriteCommand["command"];
export const WRITE_COMMAND_NAMES = WriteCommandSchema.options.map(
  (schema) => schema.shape.command.value,
);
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
type LegacyWriteCommandName = "insert" | "replace" | "remove";
export type DocumentCommandName =
  | "read"
  | WriteCommandName
  | NamespaceCommandName
  | "copy"
  | "restore"
  | LegacyWriteCommandName;

export function toReadCommand({ path, version, ...fields }: ReadToolInput): ReadCommand {
  return { path, ...fields };
}

export function toEditCommand({
  path,
  edits,
}: EditToolInput): Extract<WriteCommand, { command: "edit" }> {
  return { command: "edit", path, edits };
}

export function toWriteCommand({
  path,
  content,
}: WriteFileToolInput): Extract<WriteCommand, { command: "create" }> {
  return { command: "create", path, content };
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
  return edit === undefined ? { command: "undo", path, count } : { command: "revert", path, edit };
}

export type DocumentToolCommand = WriteCommand | NamespaceCommand;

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
