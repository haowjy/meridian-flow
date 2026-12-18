import { classifyTreeEntry, type TreeEntryKind } from "@meridian/contracts/address";
import { entryExtension, entrySegment } from "@meridian/contracts/protocol";
import { type BlobRef, ROOT, type TreeRecord } from "./record.js";
import type { TreeNode, TreeProjection } from "./replay.js";

export type ProjectedRow = {
  id: string;
  kind: "folder" | "document" | "mount";
  parentId: string | null;
  name: string;
  suffix: string | null;
  extension: string;
  filetype: string | null;
  kindInTree: TreeEntryKind;
  rank: string;
  deleted: boolean;
  blob: BlobRef | null;
};

export type DraftRow = ProjectedRow & { existsOnlyInDraft: boolean; changed: boolean };

function toRow(node: TreeNode): ProjectedRow {
  return {
    id: node.id,
    kind: node.kind === "file" ? "document" : node.kind,
    parentId: node.parent === ROOT ? null : node.parent,
    name: node.name,
    suffix: node.suffix ?? null,
    extension: entryExtension(node),
    filetype: node.filetype ?? null,
    kindInTree: "normal",
    rank: node.rank,
    deleted: node.trashed,
    blob: node.blob ?? null,
  };
}

export function projectedRows(projection: TreeProjection): Map<string, ProjectedRow> {
  const rows = new Map([...projection.nodes.values()].map((node) => [node.id, toRow(node)]));
  const paths = new Map<string, string>();
  const pathOf = (row: ProjectedRow): string => {
    const known = paths.get(row.id);
    if (known !== undefined) return known;
    const parent = row.parentId === null ? undefined : rows.get(row.parentId);
    const segment = entrySegment(row.name, row.suffix);
    const path = parent ? `${pathOf(parent)}/${segment}` : segment;
    paths.set(row.id, path);
    return path;
  };
  for (const row of rows.values()) row.kindInTree = classifyTreeEntry(pathOf(row));
  return rows;
}

function sameFacts(a: ProjectedRow, b: ProjectedRow): boolean {
  return (
    a.kind === b.kind &&
    a.parentId === b.parentId &&
    a.name === b.name &&
    a.extension === b.extension &&
    a.filetype === b.filetype &&
    a.rank === b.rank &&
    a.deleted === b.deleted &&
    sameBlob(a.blob, b.blob)
  );
}

const sameBlob = (a: BlobRef | null, b: BlobRef | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.storageKey === b.storageKey &&
    a.mime === b.mime &&
    a.size === b.size &&
    (a.hasPreview ?? false) === (b.hasPreview ?? false) &&
    a.imageDimensions?.width === b.imageDimensions?.width &&
    a.imageDimensions?.height === b.imageDimensions?.height &&
    a.previewDimensions?.width === b.previewDimensions?.width &&
    a.previewDimensions?.height === b.previewDimensions?.height);

function same(a: ProjectedRow, b: ProjectedRow): boolean {
  const draft = (row: ProjectedRow) => row as Partial<DraftRow>;
  return (
    sameFacts(a, b) &&
    a.suffix === b.suffix &&
    a.kindInTree === b.kindInTree &&
    draft(a).existsOnlyInDraft === draft(b).existsOnlyInDraft &&
    draft(a).changed === draft(b).changed
  );
}

export function pendingCreates(
  pending: readonly TreeRecord[],
  kind?: "document" | "folder",
): Set<string> {
  return new Set(
    pending.flatMap((r) => (r.type === "create" && (!kind || r.kind === kind) ? [r.node] : [])),
  );
}

export function draftRows(
  live: ReadonlyMap<string, ProjectedRow>,
  draft: ReadonlyMap<string, ProjectedRow>,
  pending: readonly TreeRecord[],
): Map<string, DraftRow> {
  const created = pendingCreates(pending);
  const out = new Map<string, DraftRow>();
  for (const row of draft.values()) {
    const base = live.get(row.id);
    if (!base || (created.has(row.id) && !row.deleted))
      out.set(row.id, { ...row, existsOnlyInDraft: true, changed: true });
    else if (!(base.deleted && row.deleted) && !same(base, row))
      out.set(row.id, { ...row, existsOnlyInDraft: false, changed: !sameFacts(base, row) });
  }
  return out;
}

export function changedRows<Row extends ProjectedRow>(
  prev: ReadonlyMap<string, Row>,
  next: ReadonlyMap<string, Row>,
): { upserts: Row[]; gone: string[] } {
  const upserts = [...next.values()].filter((row) => {
    const was = prev.get(row.id);
    return !was || !same(was, row);
  });
  const gone = [...prev.keys()].filter((id) => !next.has(id));
  return { upserts, gone };
}
