import { type AgentFinding, importDialectSchema } from "@meridian/contracts/agents";
import { parse, stringify } from "smol-toml";
import { z } from "zod";

export const IMPORT_RECORD_PATH = "import.toml";

const named = z.string().min(1);
const paths = z.array(named);
const taken = z.object({
  url: named.optional(),
  version: named.optional(),
  subpath: named.optional(),
  commit: named,
  content: z.object({ url: named, commit: named, subpath: named.optional() }).optional(),
  translator: named,
  baseline: named.optional(),
  unresolved: named.optional(),
});

const recordFields = z.object({
  name: named,
  url: named.optional(),
  upload: z.object({ name: named, digest: named, importedAt: named }).optional(),
  version: named.optional(),
  subpath: named.optional(),
  plugin: named.optional(),
  dialect: importDialectSchema.optional(),
  items: paths.optional(),
  taken,
});

const updateFields = z.object({
  update: named,
  members: paths,
  replaced: paths,
  created: paths,
  deleted: paths,
  removed: z.array(z.object({ folder: named, record: recordFields, deleted: paths })).optional(),
});

const recordSchema = recordFields
  .extend({
    previous: z
      .union([taken.extend(updateFields.shape), updateFields.extend({ added: z.literal(true) })])
      .optional(),
  })
  .refine(
    ({ plugin, subpath, dialect }) =>
      plugin === undefined || (subpath === undefined && dialect === undefined),
    {
      message: "plugin cannot be used with subpath or dialect",
      path: ["plugin"],
    },
  );

export type ImportRecord = z.infer<typeof recordSchema>;
type ImportRecordRead = { record: ImportRecord } | { finding: AgentFinding };

const unreadable = (reason: string, path: AgentFinding["path"] = []): ImportRecordRead => ({
  finding: {
    file: IMPORT_RECORD_PATH,
    code: "flow.import-record-unreadable",
    severity: "warning",
    path,
    message: `Couldn't read import.toml: ${reason}`,
  },
});

export function readImportRecord(text: string): ImportRecordRead {
  let value: unknown;
  try {
    value = parse(text);
  } catch (error) {
    return unreadable(error instanceof Error ? error.message : String(error));
  }
  const result = recordSchema.safeParse(value);
  if (result.success) return { record: result.data };
  const issue = result.error.issues[0];
  return unreadable(
    issue.message,
    issue.path.map((key) => (typeof key === "number" ? key : String(key))),
  );
}

export const writeImportRecord = (record: ImportRecord): string => stringify(record);

export function readPackageImport(files: Record<string, string>): {
  record?: ImportRecord;
  finding?: AgentFinding;
} {
  const text = files[IMPORT_RECORD_PATH];
  return text === undefined ? {} : readImportRecord(text);
}

export type ImportTaken = ImportRecord["taken"];
export type ImportPrevious = NonNullable<ImportRecord["previous"]>;

export function writeRestoredRecord(
  record: Omit<ImportRecord, "previous">,
  previous: ImportTaken,
): string {
  return writeImportRecord({ ...record, taken: taken.parse(previous) });
}

export const chosenImport = (record: ImportRecord | undefined) =>
  Boolean(record?.url || record?.upload);
