import { type Actor, type BlobRef, ROOT, type TreeRecord } from "./record.js";

const ID = /^[0-9a-zA-Z_-]{1,64}$/;
const LIST_PLACE = /^list:[0-9a-zA-Z_-]{1,64}$/;
const TYPE = /^[0-9a-zA-Z_.+-]{1,64}$/;
const MAX_CASCADE = 100_000;
const BASE = ["id", "node", "actor", "draft", "type", "undoes"];
const SERVER_BASE = ["carries", "appliedBy", "fromDraft", "restores", "restoredBy"];
const FIELDS = new Map<string, readonly string[]>([
  ["create", [...BASE, "kind", "name", "parent", "rank", "filetype", "provisional"]],
  ["move", [...BASE, "parent", "rank", "from"]],
  ["rename", [...BASE, "name", "fromName", "filetype"]],
  ["delete", [...BASE, "cascade"]],
  ["restore", BASE],
  ["replace", BASE],
]);
const SERVER_FIELDS = new Map<string, readonly string[]>([
  ["create", ["blob"]],
  ["replace", ["blob"]],
  ["purge", [...BASE, "delete", "nodes"]],
  ["delete", ["attachedTo"]],
]);
const RETIRED = new Map<string, readonly string[]>([
  ["move", ["name"]],
  ["create", ["hasProperties", "aliases"]],
]);

export type ReadRecord = { ok: true; record: TreeRecord } | { ok: false; why: string };

const plainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

const RANK = /^[A-Za-z][0-9A-Za-z]*$/;
const SMALLEST_RANK = `A${"0".repeat(26)}`;

// Validate fractional-index ranks exactly; the generator accepts out-of-alphabet characters as zero
function isRank(value: unknown): value is string {
  if (typeof value !== "string" || !RANK.test(value) || value === SMALLEST_RANK) return false;
  const head = value.charCodeAt(0);
  const integerLength = head >= 97 ? head - 97 + 2 : 90 - head + 2;
  return value.length === integerLength || (value.length > integerLength && !value.endsWith("0"));
}

function read(value: unknown): ReadRecord {
  const fail = (why: string): ReadRecord => ({ ok: false, why });
  if (!plainObject(value)) return fail("not a record");
  const kind = typeof value.type === "string" ? value.type : undefined;
  const clientFields = kind === undefined ? undefined : FIELDS.get(kind);
  const serverFields = kind === undefined ? undefined : SERVER_FIELDS.get(kind);
  if (!clientFields && !serverFields) return fail("unknown type");
  const allowed = [...(clientFields ?? []), ...SERVER_BASE, ...(serverFields ?? [])];
  // Accept retired fields on old records but drop them from the replayed record
  for (const key of Object.keys(value))
    if (
      !allowed.includes(key) &&
      !RETIRED.get(kind as string)?.includes(key) &&
      value[key] !== undefined
    )
      return fail(`field ${key}`);
  const matches = (v: unknown, pattern: RegExp): v is string =>
    typeof v === "string" && pattern.test(v);
  const optional = <T>(v: unknown, ok: (v: unknown) => v is T): v is T | undefined =>
    v === undefined || ok(v);
  const id = (v: unknown): v is string => matches(v, ID);
  const who = (v: unknown): v is string => typeof v === "string" && v.length > 0;
  const name = (v: unknown): v is string => typeof v === "string";

  const { node, actor, draft } = value;
  if (!id(value.id) || !id(node) || node === ROOT) return fail("id");
  if (typeof actor !== "string" || actor.length === 0) return fail("actor");
  if (draft !== null && !id(draft)) return fail("draft");
  const { undoes, carries, appliedBy, fromDraft, restores, restoredBy } = value;
  if (!optional(undoes, id)) return fail("undoes");
  if (
    !optional(carries, id) ||
    !optional(fromDraft, id) ||
    !optional(restores, id) ||
    !optional(appliedBy, who) ||
    !optional(restoredBy, who)
  )
    return fail("applied copy");
  const base = {
    id: value.id,
    node,
    actor: actor as Actor,
    draft,
    ...(undoes === undefined ? {} : { undoes }),
    ...(carries === undefined ? {} : { carries }),
    ...(appliedBy === undefined ? {} : { appliedBy }),
    ...(fromDraft === undefined ? {} : { fromDraft }),
    ...(restores === undefined ? {} : { restores }),
    ...(restoredBy === undefined ? {} : { restoredBy }),
  };

  switch (kind) {
    case "create": {
      const { kind: nodeKind, parent, rank, filetype, provisional } = value;
      const { blob } = value;
      if (
        nodeKind !== "folder" &&
        nodeKind !== "document" &&
        nodeKind !== "file" &&
        nodeKind !== "mount"
      )
        return fail("kind");
      if (nodeKind === "document" ? !matches(filetype, TYPE) : filetype !== undefined)
        return fail("filetype");
      if (provisional !== undefined && provisional !== true) return fail("provisional");
      if (typeof value.name !== "string") return fail("create");
      if (!id(parent) || !isRank(rank)) return fail("create");
      if (blob !== undefined && !isBlob(blob)) return fail("server field");
      return {
        ok: true,
        record: {
          ...base,
          type: "create",
          kind: nodeKind,
          name: value.name,
          parent,
          rank,
          ...(typeof filetype === "string" ? { filetype } : {}),
          ...(provisional === undefined ? {} : { provisional }),
          ...(blob === undefined ? {} : { blob: copyBlob(blob) }),
        },
      };
    }
    case "move": {
      const { parent, rank, from } = value;
      const place = (v: unknown): v is string => id(v) || matches(v, LIST_PLACE);
      if (!place(parent) || !isRank(rank)) return fail("move");
      if (!plainObject(from) || Object.keys(from).length !== 2) return fail("from");
      if (!place(from.parent) || !(from.rank === "" || isRank(from.rank))) return fail("from");
      return {
        ok: true,
        record: {
          ...base,
          type: "move",
          parent,
          rank,
          from: { parent: from.parent, rank: from.rank },
        },
      };
    }
    case "rename": {
      const { fromName, filetype } = value;
      if (filetype !== undefined && !matches(filetype, TYPE)) return fail("filetype");
      if (!name(value.name) || typeof fromName !== "string") return fail("rename");
      return {
        ok: true,
        record: {
          ...base,
          type: "rename",
          name: value.name,
          fromName,
          ...(filetype === undefined ? {} : { filetype }),
        },
      };
    }
    case "replace": {
      const { blob } = value;
      if (blob === undefined && undoes !== undefined)
        return { ok: true, record: { ...base, type: "replace" } };
      if (!isBlob(blob)) return fail("replace");
      return { ok: true, record: { ...base, type: "replace", blob: copyBlob(blob) } };
    }
    case "delete": {
      const { cascade, attachedTo } = value;
      if (!isIds(cascade, MAX_CASCADE) || !optional(attachedTo, id)) return fail("cascade");
      return {
        ok: true,
        record: {
          ...base,
          type: "delete",
          cascade: [...cascade],
          ...(attachedTo === undefined ? {} : { attachedTo }),
        },
      };
    }
    case "purge": {
      const { nodes } = value;
      if (!matches(value.delete, ID)) return fail("delete");
      if (!isIds(nodes, MAX_CASCADE + 1)) return fail("nodes");
      return {
        ok: true,
        record: { ...base, type: "purge", delete: value.delete, nodes: [...nodes] },
      };
    }
    default:
      return { ok: true, record: { ...base, type: "restore" } };
  }
}

const isIds = (v: unknown, max: number): v is string[] =>
  Array.isArray(v) &&
  Object.getPrototypeOf(v) === Array.prototype &&
  v.length <= max &&
  v.every((member) => typeof member === "string" && ID.test(member));

const isDimensions = (v: unknown): v is { width: number; height: number } =>
  plainObject(v) &&
  typeof v.width === "number" &&
  Number.isInteger(v.width) &&
  v.width > 0 &&
  typeof v.height === "number" &&
  Number.isInteger(v.height) &&
  v.height > 0;

const isBlob = (v: unknown): v is BlobRef =>
  plainObject(v) &&
  typeof v.storageKey === "string" &&
  typeof v.mime === "string" &&
  typeof v.size === "number" &&
  Number.isFinite(v.size) &&
  (v.hasPreview === undefined || typeof v.hasPreview === "boolean") &&
  (v.imageDimensions === undefined || isDimensions(v.imageDimensions)) &&
  (v.previewDimensions === undefined || isDimensions(v.previewDimensions));

const copyBlob = (blob: BlobRef): BlobRef => ({
  storageKey: blob.storageKey,
  mime: blob.mime,
  size: blob.size,
  ...(blob.hasPreview === undefined ? {} : { hasPreview: blob.hasPreview }),
  ...(blob.imageDimensions === undefined
    ? {}
    : {
        imageDimensions: { width: blob.imageDimensions.width, height: blob.imageDimensions.height },
      }),
  ...(blob.previewDimensions === undefined
    ? {}
    : {
        previewDimensions: {
          width: blob.previewDimensions.width,
          height: blob.previewDimensions.height,
        },
      }),
});

const stored = new WeakMap<object, ReadRecord>();

export function readStored(value: unknown): ReadRecord {
  if (typeof value !== "object" || value === null) return read(value);
  const held = stored.get(value);
  if (held) return held;
  const result = read(value);
  stored.set(value, result);
  if (result.ok) stored.set(result.record, result);
  return result;
}

export function writable(record: TreeRecord): TreeRecord {
  const read = readStored(record);
  if (!read.ok)
    throw new Error(`a ${record.type} of ${record.node} the list cannot hold: ${read.why}`);
  return read.record;
}
