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
      "`outline` shows only the headings. `edits` lists your edits newest first with available commands; `changes`, your draft's changes as CriticMarkup. Neither takes `in`, `around` or `version`.",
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

const SOURCE_PATH = z.string().min(1).describe(DOCUMENT_NAMES_DESCRIPTION);

const CopySourceSchema = z
  .object({
    path: SOURCE_PATH,
    in: BlockSelectorSchema.optional(),
    version: DocumentVersionSchema.optional(),
  })
  .strict();

const BLOCK_COPY_SOURCE = CopySourceSchema.describe(
  "Copy these blocks instead of `content`. Give exactly one of `content` or `from`.",
).optional();

const OVERWRITE = z
  .boolean()
  .optional()
  .describe(
    "Replace the entire document you read at `path`, preserving later edits. Without a read, replace the current text.",
  );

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
      overwrite: OVERWRITE,
    },
  },
  copy: {
    description: "Copy a document, or part of it, to `path`. The copy starts with its own history.",
    fields: {
      from: CopySourceSchema.describe(
        "Document to copy. Select part of it with `in` or a `#heading-slug` in `path`.",
      ),
      overwrite: OVERWRITE,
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

const NAMESPACE_BRANCHES = {
  move: {
    description:
      "Move or rename a document or folder: from `from.path` to `path` (a folder ends in `/`). Its identity, content and history stay the same. Links to a moved document follow it. A `path` that ends in `/` and names another existing folder (or any folder, for a document) is the folder it goes into, under its own name; otherwise `path` is where the node itself ends up, its name included. To reorder, give the node's own `path` with `position`. `from.paths` moves several into the folder `path` at once. A move from a project's files to `~/`, or back, copies instead: the original stays where it is. A drafted move waits for the user's review.",
    fields: {
      from: z
        .object({
          path: SOURCE_PATH.optional().describe("The document or folder to move."),
          paths: z
            .array(SOURCE_PATH)
            .min(1)
            .optional()
            .describe("Several to move into the folder `path`; each is decided on its own."),
        })
        .strict(),
      position: z
        .discriminatedUnion("kind", [
          z.object({ kind: z.literal("start") }).strict(),
          z.object({ kind: z.literal("end") }).strict(),
          z.object({ kind: z.enum(["before", "after"]), sibling: SOURCE_PATH }).strict(),
        ])
        .optional()
        .describe(
          "Position among the destination folder's children. Before/after names a sibling path; omit to use normal move placement.",
        ),
    },
  },
  delete: {
    description:
      "Delete the document or folder at `path` (a folder ends in `/`, and goes with what is in it); to remove part of a document, use `remove`. `undo` with the handle restores it. Links to it keep pointing at it and work again only when it is restored, not when a new document takes the path.",
    fields: {},
  },
  restore: {
    description:
      "Bring back a document or folder from Trash, named by the path it had when it was deleted. `undo` takes back your own deletion; this restores one made by anyone.",
    fields: {},
  },
} as const;

type TargetKey = "file" | "path";

function addNamespaceIssues(
  ctx: z.RefinementCtx,
  value: { command: string; path?: string; from?: { path?: string; paths?: string[] } },
): void {
  const fragment = (path: string | undefined) =>
    path === undefined ? undefined : splitDocumentFile(path).fragment;
  const issue = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: "custom", path, message, input: value });
  if (
    (value.command === "delete" || value.command === "restore") &&
    fragment(value.path) !== undefined
  )
    issue(
      ["path"],
      `Can't ${value.command} a section: \`${value.command}\` takes a whole document. A \`#fragment\` is not allowed.`,
    );
  if (value.command !== "move") return;
  const { path, paths } = value.from ?? {};
  if ((path === undefined) === (paths === undefined))
    issue(["from"], "Exactly one of `from.path` or `from.paths` is required.");
  for (const item of path === undefined ? (paths ?? []) : [path])
    if (fragment(item) !== undefined)
      issue(
        ["from"],
        "Can't move a section: `move` takes a whole document. A `#fragment` is not allowed in the path.",
      );
  if (fragment(value.path) !== undefined)
    issue(
      ["path"],
      "Can't move to a section: `path` must name a whole document. A `#fragment` is not allowed in `path`.",
    );
  if (paths !== undefined && value.path !== undefined && !value.path.endsWith("/"))
    issue(["path"], "With `from.paths`, `path` is the folder they go into: end it with `/`.");
}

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
    of("copy"),
    of("insert"),
    of("replace"),
    of("remove"),
    of("undo"),
    of("revert"),
  ] as const;
}

function namespaceBranches<Target extends z.ZodRawShape>(target: Target) {
  const of = <Command extends keyof typeof NAMESPACE_BRANCHES>(command: Command) =>
    branch(
      command,
      target,
      NAMESPACE_BRANCHES[command] as {
        description: string;
        fields: (typeof NAMESPACE_BRANCHES)[Command]["fields"];
      },
    );
  return [of("move"), of("delete"), of("restore")] as const;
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
  if (command === "insert" || command === "replace" || command === "copy") {
    for (const issue of copySourceIssues(command, fields as CopySourceFields)) {
      ctx.addIssue({ code: "custom", path: issue.path, message: issue.message, input: value });
    }
  }
  if (command === "move" || command === "delete" || command === "restore")
    addNamespaceIssues(ctx, value as Parameters<typeof addNamespaceIssues>[1]);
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
const WRITE_TARGET = {
  path: z
    .string()
    .min(1)
    .describe(
      "Path of the document this command creates or changes. For `move`, the destination. `move` and `delete` take whole documents; other commands may add `#heading-slug` for one section. " +
        DOCUMENT_NAMES_DESCRIPTION,
    ),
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
    .strictObject({ path: READ_TARGET.path, edits: EDITS })
    .superRefine(({ path, edits }, ctx) => editIssues(path, edits, ctx)),
);
export const WriteFileToolInputSchema = z.preprocess(
  (value) => aliases(value, PATH_ALIASES),
  z
    .strictObject({
      path: READ_TARGET.path,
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
        .union([SOURCE_PATH, z.array(SOURCE_PATH).min(1)])
        .describe("Source path or paths. A folder ends in /."),
      to: SOURCE_PATH.describe("Destination path. End with / to move into a folder."),
      copy: z.boolean().optional().describe("Copy instead of moving."),
      position: z.enum(["start", "end"]).optional().describe("Place first or last among siblings."),
      before: SOURCE_PATH.optional().describe("Place immediately before this sibling."),
      after: SOURCE_PATH.optional().describe("Place immediately after this sibling."),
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
    path: SOURCE_PATH.refine(
      (path) => splitDocumentFile(path).fragment === undefined,
      "delete takes a whole path, not a #fragment.",
    ),
  }),
);
export const UndoToolInputSchema = z
  .strictObject({
    path: READ_TARGET.path,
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

const NamespaceCommandSchema = z.discriminatedUnion("command", namespaceBranches(WRITE_TARGET));
export type NamespaceCommand = z.infer<typeof NamespaceCommandSchema>;
export type NamespaceCommandName = NamespaceCommand["command"];
export type DocumentCommandName = "read" | WriteCommandName | NamespaceCommandName;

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
}: MoveToolInput): Extract<NamespaceCommand, { command: "move" }> & { copy?: boolean } {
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

// Used by the server registration until it switches to the flat tools.
export const ServerWriteCommandSchema = z
  .discriminatedUnion("command", [
    ...mutationBranches(WRITE_TARGET),
    ...namespaceBranches(WRITE_TARGET),
  ])
  .superRefine((value, ctx) => refineMutation(value, ctx, "path"));
export type ServerWriteCommand = z.infer<typeof ServerWriteCommandSchema>;
