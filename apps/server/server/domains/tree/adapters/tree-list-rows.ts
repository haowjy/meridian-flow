import type { DocumentId, DraftId, ProjectId, UserId } from "@meridian/contracts";
import { entrySegment, filetypeForStoredFile } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { documents, draftTreeNodes, treeNodeIds, treeNodes } from "@meridian/database/schema";
import {
  type BlobRef,
  type CreateRecord,
  changedFolders,
  changedRows,
  type DraftRow,
  deleteCovering,
  draftRows,
  LIVE,
  listRecords,
  type ProjectedRow,
  pendingRecords,
  projectedRows,
  replayView,
  type TreeProjection,
  type TreeRecord,
} from "@meridian/project-tree";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { LoroDoc } from "loro-crdt";
import { chunks } from "../../../shared/chunks.js";
import { currentDrizzleDb, type DrizzleDb } from "../../../shared/drizzle-transaction.js";
import { testHook } from "../../../shared/test-hooks.js";
import { isUuid } from "../../../shared/uuid.js";
import { recordLocationHistory } from "../node-locations.js";
import { pendingText } from "../pending-documents.js";
import type { DraftLinkChange } from "../ports/link-ahead-registry.js";
import type { TreeList } from "../ports/tree-list-store.js";
import { ownerColumns } from "../source-owner.js";
import { keptDrafts } from "./tree-list-facts.js";

const BATCH = 500;

type LiveRow = ProjectedRow & {
  version: bigint;
  trashRecord: string | null;
  trashedAt: Date | null;
};

function shownRows(projection: TreeProjection): Map<string, ProjectedRow> {
  const rows = projectedRows(projection);
  for (const node of projection.nodes.values()) {
    const row = rows.get(node.id);
    if (node.purged) rows.delete(node.id);
    else if (row && node.kind === "file")
      row.filetype = filetypeForStoredFile(node.blob?.mime ?? "application/octet-stream");
  }
  return rows;
}

function trashRecords(
  projection: TreeProjection,
  actors: ReadonlyMap<string, string>,
): Map<string, { record: string; by: string | null }> {
  const out = new Map<string, { record: string; by: string | null }>();
  for (const entry of projection.trash)
    for (const id of [entry.node, ...entry.cascade])
      if (deleteCovering(projection, id) === entry)
        out.set(id, { record: entry.id, by: actors.get(entry.from ?? entry.id) ?? null });
  return out;
}

function addressReader(
  rows: ReadonlyMap<string, ProjectedRow>,
  base?: ReadonlyMap<string, ProjectedRow>,
) {
  const memo = new Map<string, string>();
  const addressOf = (row: ProjectedRow): string => {
    const known = memo.get(row.id);
    if (known) return known;
    const parent =
      row.parentId === null ? undefined : (rows.get(row.parentId) ?? base?.get(row.parentId));
    const segment = entrySegment(row.name, row.suffix);
    const address = parent ? `${addressOf(parent)}/${segment}` : segment;
    memo.set(row.id, address);
    return address;
  };
  return addressOf;
}

function storedFieldsOf(blob: BlobRef | null) {
  return {
    storageUrl: blob?.storageKey ?? null,
    mimeType: blob?.mime ?? null,
    sizeBytes: blob?.size ?? null,
    hasPreview: blob?.hasPreview ?? false,
    imageWidth: blob?.imageDimensions?.width ?? null,
    imageHeight: blob?.imageDimensions?.height ?? null,
    previewWidth: blob?.previewDimensions?.width ?? null,
    previewHeight: blob?.previewDimensions?.height ?? null,
  };
}

function sameBlob(a: BlobRef | null, b: BlobRef | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.storageKey === b.storageKey &&
    a.mime === b.mime &&
    a.size === b.size &&
    Boolean(a.hasPreview) === Boolean(b.hasPreview) &&
    a.imageDimensions?.width === b.imageDimensions?.width &&
    a.imageDimensions?.height === b.imageDimensions?.height &&
    a.previewDimensions?.width === b.previewDimensions?.width &&
    a.previewDimensions?.height === b.previewDimensions?.height
  );
}

const columnsOf = (row: ProjectedRow) => ({
  id: row.id,
  kind: row.kind,
  parentId: row.parentId,
  name: row.name,
  suffix: row.suffix,
  extension: row.extension,
  fileType: row.filetype,
  kindInTree: row.kindInTree,
  rank: row.rank,
  ...storedFieldsOf(row.blob),
});

type StoredColumns = {
  storageUrl: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  hasPreview: boolean;
  imageWidth: number | null;
  imageHeight: number | null;
  previewWidth: number | null;
  previewHeight: number | null;
};

function blobOf(row: StoredColumns): BlobRef | null {
  if (row.storageUrl === null) return null;
  return {
    storageKey: row.storageUrl,
    mime: row.mimeType ?? "application/octet-stream",
    size: row.sizeBytes ?? 0,
    ...(row.hasPreview ? { hasPreview: true } : {}),
    ...(row.imageWidth !== null && row.imageHeight !== null
      ? { imageDimensions: { width: row.imageWidth, height: row.imageHeight } }
      : {}),
    ...(row.previewWidth !== null && row.previewHeight !== null
      ? { previewDimensions: { width: row.previewWidth, height: row.previewHeight } }
      : {}),
  };
}

const storedSet = {
  storageUrl: sql`excluded.storage_url`,
  mimeType: sql`excluded.mime_type`,
  sizeBytes: sql`excluded.size_bytes`,
  hasPreview: sql`excluded.has_preview`,
  imageWidth: sql`excluded.image_width`,
  imageHeight: sql`excluded.image_height`,
  previewWidth: sql`excluded.preview_width`,
  previewHeight: sql`excluded.preview_height`,
};

async function loadLive(tx: DrizzleDb, listId: string): Promise<Map<string, LiveRow>> {
  const rows = await tx.select().from(treeNodes).where(eq(treeNodes.listId, listId));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        kind: row.kind,
        parentId: row.parentId,
        name: row.name,
        suffix: row.suffix,
        extension: row.extension,
        filetype: row.fileType,
        kindInTree: row.kindInTree,
        rank: row.rank,
        blob: blobOf(row),
        deleted: row.trashRecord !== null,
        version: row.locationVersion,
        trashRecord: row.trashRecord,
        trashedAt: row.trashedAt,
      },
    ]),
  );
}

async function loadDrafts(
  tx: DrizzleDb,
  listId: string,
): Promise<Map<string, Map<string, DraftRow>>> {
  const rows = await tx.select().from(draftTreeNodes).where(eq(draftTreeNodes.listId, listId));
  const out = new Map<string, Map<string, DraftRow>>();
  for (const row of rows) {
    const byNode = out.get(row.draftId) ?? new Map<string, DraftRow>();
    byNode.set(row.id, {
      id: row.id,
      kind: row.kind,
      parentId: row.parentId,
      name: row.name,
      suffix: row.suffix,
      extension: row.extension,
      filetype: row.fileType,
      kindInTree: row.kindInTree,
      rank: row.rank,
      blob: blobOf(row),
      deleted: row.deleted,
      existsOnlyInDraft: row.existsOnlyInDraft,
      changed: row.changed,
    });
    out.set(row.draftId, byNode);
  }
  return out;
}

export class NodeIdRefusedError extends Error {
  constructor(readonly nodeId: string) {
    super("a node id that is taken or not a uuid");
  }
}

/**
 * Claims the node ids the records create, in the admitting transaction: the claim table's key is
 * the claim, so two lists that admit one id at once cannot both hold it. An id a document row or a
 * list already has is taken too. A document's Live room does not count: an import seeds each
 * text under the id its create will have, before the create.
 */
export async function claimNodeIds(
  tx: DrizzleDb,
  listId: string,
  records: readonly TreeRecord[],
): Promise<Set<string>> {
  const ids = [
    ...new Set(records.flatMap((record) => (record.type === "create" ? [record.node] : []))),
  ];
  const refused = new Set(ids.filter((id) => !isUuid(id)));
  for (const batch of chunks(ids.filter(isUuid), BATCH)) {
    const list = sql.join(
      batch.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const used = await tx.execute<{ id: string }>(sql`
      SELECT id::text AS id FROM documents WHERE id IN (${list})
      UNION ALL SELECT id::text FROM tree_lists WHERE id IN (${list})`);
    for (const row of used) refused.add(row.id);
    const open = batch.filter((id) => !refused.has(id));
    if (open.length === 0) continue;
    const won = await tx
      .insert(treeNodeIds)
      .values(open.map((id) => ({ id: id as DocumentId, listId: listId as DocumentId })))
      .onConflictDoNothing({ target: treeNodeIds.id })
      .returning({ id: treeNodeIds.id });
    const held = new Set(won.map((row) => row.id as string));
    for (const id of open) if (!held.has(id)) refused.add(id);
  }
  return refused;
}

async function dropUnowned(
  tx: DrizzleDb,
  listId: string,
  prev: ReadonlyMap<string, unknown>,
  next: Map<string, unknown>,
): Promise<void> {
  const fresh = [...next.keys()].filter((id) => !prev.has(id));
  const owned = new Set<string>();
  for (const batch of chunks(fresh.filter(isUuid), BATCH))
    for (const row of await tx
      .select({ id: treeNodeIds.id })
      .from(treeNodeIds)
      .where(and(eq(treeNodeIds.listId, listId), inArray(treeNodeIds.id, batch))))
      owned.add(row.id as string);
  for (const id of fresh) if (!owned.has(id)) next.delete(id);
}

async function insertDocumentRows(
  tx: DrizzleDb,
  owner: TreeList,
  records: readonly TreeRecord[],
  shown: (id: string) => boolean,
): Promise<CreateRecord[]> {
  const created = records.flatMap((record) =>
    record.type === "create" &&
    (record.kind === "document" || record.kind === "file") &&
    shown(record.node)
      ? [record]
      : [],
  );
  for (const batch of chunks(created, BATCH))
    await tx.insert(documents).values(
      batch.map((record) => ({
        id: record.node as DocumentId,
        projectId: ownerColumns(owner).projectId as ProjectId | null,
        userId: ownerColumns(owner).userId as UserId | null,
        // Expand/contract dual-write (#2568): keep `documents` populated for rollbacks.
        ...(record.kind === "file" ? storedFieldsOf(record.blob ?? null) : {}),
      })),
    );
  return created;
}

async function writeLive(
  tx: DrizzleDb,
  listId: string,
  prev: ReadonlyMap<string, LiveRow>,
  next: Map<string, ProjectedRow>,
  trash: ReadonlyMap<string, { record: string; by: string | null }>,
  made: ReadonlySet<string>,
): Promise<{
  changed: string[];
  reassigned: string[];
  arrivals: DocumentId[];
  movedDocuments: DocumentId[];
}> {
  await dropUnowned(tx, listId, prev, next);
  const trashed = (id: string) => (next.get(id)?.deleted ? (trash.get(id) ?? null) : null);
  const trashOf = (id: string) => trashed(id)?.record ?? null;
  const { upserts, gone } = changedRows(prev, next);
  const retrashed = [...next.keys()].filter(
    (id) => prev.has(id) && (prev.get(id)?.trashRecord ?? null) !== trashOf(id),
  );
  if (upserts.length === 0 && gone.length === 0 && retrashed.length === 0)
    return { changed: [], reassigned: [], arrivals: [], movedDocuments: [] };

  const was = addressReader(prev);
  const now = addressReader(next);
  const oldPath = (id: string) => {
    const row = prev.get(id);
    return row ? was(row) : undefined;
  };
  const newPath = (id: string) => {
    const row = next.get(id);
    return row ? now(row) : undefined;
  };
  const moved = (id: string) =>
    oldPath(id) !== newPath(id) || prev.get(id)?.deleted !== next.get(id)?.deleted;
  const bumped = [...next.keys()].filter((id) => prev.has(id) && moved(id));
  const bumpedIds = new Set(bumped);
  const changed = new Map(upserts.map((row) => [row.id, row]));
  for (const id of [...bumpedIds, ...retrashed]) {
    const row = next.get(id);
    if (row) changed.set(id, row);
  }

  const values = [...changed.values()].map((row) => {
    const before = prev.get(row.id);
    const trashRecord = trashOf(row.id);
    return {
      ...columnsOf(row),
      listId,
      locationVersion: (before?.version ?? 0n) + (bumpedIds.has(row.id) ? 1n : 0n),
      trashRecord,
      trashedBy: trashed(row.id)?.by ?? null,
      trashedAt:
        trashRecord === null
          ? null
          : before?.trashRecord === trashRecord
            ? before.trashedAt
            : new Date(),
    };
  });
  for (const batch of chunks(values, BATCH))
    await tx
      .insert(treeNodes)
      .values(batch)
      .onConflictDoUpdate({
        target: treeNodes.id,
        set: {
          kind: sql`excluded.kind`,
          parentId: sql`excluded.parent_id`,
          name: sql`excluded.name`,
          suffix: sql`excluded.suffix`,
          extension: sql`excluded.extension`,
          fileType: sql`excluded.file_type`,
          kindInTree: sql`excluded.kind_in_tree`,
          rank: sql`excluded.rank`,
          ...storedSet,
          locationVersion: sql`excluded.location_version`,
          trashRecord: sql`excluded.trash_record`,
          trashedAt: sql`excluded.trashed_at`,
          trashedBy: sql`excluded.trashed_by`,
        },
      });
  // Expand/contract dual-write (#2568): mirror the effective Live blob onto `documents` whenever
  // a stored file enters Live (e.g. created and replaced in a draft, then applied) or its Live
  // blob changes, so a rolled-back server reads the current Live bytes.
  for (const row of changed.values()) {
    if (row.kind !== "document") continue;
    const before = prev.get(row.id);
    if (before ? sameBlob(before.blob, row.blob) : row.blob === null) continue;
    await tx
      .update(documents)
      .set(storedFieldsOf(row.blob))
      .where(eq(documents.id, row.id as DocumentId));
  }
  for (const batch of chunks(gone, BATCH))
    await tx
      .delete(treeNodes)
      .where(and(eq(treeNodes.listId, listId), inArray(treeNodes.id, batch)));

  const arrivals: DocumentId[] = [];
  const vacated: { listId: string; path: string; documentId: string }[] = [];
  const claimed: { listId: string; path: string }[] = [];
  for (const [id, row] of next) {
    if (row.kind !== "document" || row.deleted) continue;
    const before = prev.get(id);
    const path = now(row);
    if (before && !before.deleted && oldPath(id) === path) continue;
    arrivals.push(id as DocumentId);
    claimed.push({ listId, path });
    if (before && !before.deleted)
      vacated.push({
        listId,
        path: was(before),
        documentId: id,
      });
  }
  if (vacated.length > 0 || claimed.length > 0)
    await recordLocationHistory(tx as unknown as Database, { vacated, claimed });
  const reassigned = [...next].flatMap(([id, row]) =>
    row.kind === "document" && !prev.has(id) && !made.has(id) ? [id] : [],
  );
  const movedDocuments = bumped.filter((id) => {
    const row = next.get(id);
    return row?.kind === "document" && !row.deleted;
  }) as DocumentId[];
  return { changed: [...changed.keys(), ...gone], reassigned, arrivals, movedDocuments };
}

async function writeDraft(
  tx: DrizzleDb,
  listId: string,
  draftId: string,
  prev: ReadonlyMap<string, DraftRow>,
  next: Map<string, DraftRow>,
): Promise<string[]> {
  await dropUnowned(tx, listId, prev, next);
  const { upserts, gone } = changedRows(prev, next);
  for (const batch of chunks(upserts, BATCH))
    await tx
      .insert(draftTreeNodes)
      .values(
        batch.map((row) => ({
          ...columnsOf(row),
          draftId,
          listId,
          deleted: row.deleted,
          existsOnlyInDraft: row.existsOnlyInDraft,
          changed: row.changed,
        })),
      )
      .onConflictDoUpdate({
        target: [draftTreeNodes.draftId, draftTreeNodes.id],
        set: {
          kind: sql`excluded.kind`,
          parentId: sql`excluded.parent_id`,
          name: sql`excluded.name`,
          suffix: sql`excluded.suffix`,
          extension: sql`excluded.extension`,
          fileType: sql`excluded.file_type`,
          kindInTree: sql`excluded.kind_in_tree`,
          rank: sql`excluded.rank`,
          ...storedSet,
          deleted: sql`excluded.deleted`,
          existsOnlyInDraft: sql`excluded.exists_only_in_draft`,
          changed: sql`excluded.changed`,
        },
      });
  for (const batch of chunks(gone, BATCH))
    await tx
      .delete(draftTreeNodes)
      .where(
        and(
          eq(draftTreeNodes.listId, listId),
          eq(draftTreeNodes.draftId, draftId),
          inArray(draftTreeNodes.id, batch),
        ),
      );
  return [...upserts.map((row) => row.id), ...gone];
}

async function markUnviewed(tx: DrizzleDb, ids: readonly string[]): Promise<void> {
  for (const batch of chunks([...new Set(ids)], BATCH)) {
    const list = sql.join(
      batch.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    await tx.execute(sql`
      UPDATE documents d SET in_no_view_since = v.since
      FROM (
        SELECT d2.id, CASE WHEN EXISTS (SELECT 1 FROM tree_nodes t WHERE t.id = d2.id)
            OR EXISTS (SELECT 1 FROM draft_tree_nodes b WHERE b.id = d2.id)
          THEN NULL ELSE coalesce(d2.in_no_view_since, now()) END AS since
        FROM documents d2 WHERE d2.id IN (${list})
      ) v
      WHERE d.id = v.id AND d.in_no_view_since IS DISTINCT FROM v.since`);
  }
}

/**
 * Brings the rows to the list's replay: `added` are the records this transaction admitted, whose
 * documents get their `documents` rows. Call under the list owner's write key, after the update is
 * in the list, so the rows are never behind the list. The views replayed are live and every open
 * Work with pending tree records or pending text. Returns the creates that made a document row,
 * and the Works' drafts whose rows changed (their review count may have moved).
 */
export async function syncRows(
  db: DrizzleDb,
  list: TreeList,
  listId: string,
  doc: LoroDoc,
  added: readonly TreeRecord[],
): Promise<{
  created: CreateRecord[];
  changedDrafts: string[];
  draftLinkChanges: DraftLinkChange[];
  liveChangedUnder: string[];
  reassigned: string[];
  arrivals: DocumentId[];
  movedDocuments: DocumentId[];
}> {
  const tx = currentDrizzleDb(db as Database);
  const live = replayView(doc, LIVE);
  const liveRows = shownRows(live);

  const draftable = list.kind === "project";
  const records = listRecords(doc);
  const ids = draftable
    ? [...new Set(records.flatMap((record) => (record.draft ? [record.draft] : [])))]
    : [];
  const kept = [...(await keptDrafts(tx, ids))];
  const works = new Map<
    string,
    { rows: Map<string, ProjectedRow>; faulted: Set<string>; pending: TreeRecord[] }
  >();
  for (const draftId of kept) {
    const pending = pendingRecords(doc, draftId);
    if (pending.length === 0) continue;
    const projection = replayView(doc, { draft: draftId });
    works.set(draftId, {
      rows: shownRows(projection),
      faulted: changedFolders(live, projection, pending),
      pending,
    });
  }
  const next = new Map(
    [...works].map(([draftId, { rows, faulted, pending }]) => {
      const differing = draftRows(liveRows, rows, pending);
      for (const id of faulted) {
        const row = rows.get(id);
        if (row && !differing.get(id)?.changed)
          differing.set(id, { ...row, existsOnlyInDraft: false, changed: true });
      }
      return [draftId, differing] as const;
    }),
  );

  const created =
    added.length > 0
      ? await insertDocumentRows(
          tx,
          list,
          added,
          (id) => liveRows.has(id) || [...next.values()].some((view) => view.has(id)),
        )
      : [];
  const actors = new Map(records.map((record) => [record.id, record.actor]));
  const previousLive = await loadLive(tx, listId);
  const { changed, reassigned, arrivals, movedDocuments } = await writeLive(
    tx,
    listId,
    previousLive,
    liveRows,
    trashRecords(live, actors),
    new Set(created.map((record) => record.node)),
  );
  const purgedMounts = [...previousLive.keys()].filter((id) => {
    const node = live.nodes.get(id);
    return node?.kind === "mount" && node.purged;
  });
  for (const batch of chunks(purgedMounts, BATCH))
    await tx
      .delete(treeNodeIds)
      .where(and(eq(treeNodeIds.listId, listId), inArray(treeNodeIds.id, batch)));
  await testHook("treeList.afterLiveRows");

  const prev = draftable ? await loadDrafts(tx, listId) : new Map();
  // A draft row reads live's rows on its node and its parent (a move's place),
  // so a live change there changes the owner's list even when the draft's own rows don't.
  // `writeLive` names every node under a changed folder, so the parent covers deeper folders.
  const liveIds = new Set(changed);
  const liveChangedUnder = [...new Set([...prev.keys(), ...next.keys()])].filter((draftId) =>
    [prev.get(draftId), next.get(draftId)].some(
      (rows) =>
        rows &&
        [...rows].some(
          ([id, row]) => liveIds.has(id) || (row.parentId !== null && liveIds.has(row.parentId)),
        ),
    ),
  );
  const holding = await draftsWithText(tx, listId, [...liveIds].filter(isUuid));
  const changedDrafts: string[] = [...holding];
  liveChangedUnder.push(...holding.filter((draftId) => !liveChangedUnder.includes(draftId)));
  const draftLinkChanges: DraftLinkChange[] = [];
  for (const draftId of new Set([...prev.keys(), ...next.keys()])) {
    const before = prev.get(draftId) ?? new Map<string, DraftRow>();
    const after = next.get(draftId) ?? new Map<string, DraftRow>();
    const written = await writeDraft(tx, listId, draftId, before, after);
    if (written.length > 0) changedDrafts.push(draftId);
    changed.push(...written);
    if (!written.length && !liveChangedUnder.includes(draftId)) continue;
    const visibleDraftDocument = (row: DraftRow | undefined) =>
      row?.kind === "document" && row.existsOnlyInDraft && !row.deleted;
    const was = addressReader(before, previousLive);
    const now = addressReader(after, liveRows);
    const arrivals: DocumentId[] = [];
    const returnedFromLive: DocumentId[] = [];
    for (const row of after.values()) {
      if (!visibleDraftDocument(row)) continue;
      const prior = before.get(row.id);
      if (prior && visibleDraftDocument(prior)) {
        const a = was(prior);
        const b = now(row);
        if (a === b) continue;
      }
      const id = row.id as DocumentId;
      arrivals.push(id);
      if (previousLive.get(id)?.deleted === false && liveRows.get(id)?.deleted !== false)
        returnedFromLive.push(id);
    }
    const departed = [...before.values()].flatMap((row) =>
      visibleDraftDocument(row) && !visibleDraftDocument(after.get(row.id))
        ? [row.id as DocumentId]
        : [],
    );
    if (arrivals.length || departed.length)
      draftLinkChanges.push({ draftId: draftId as DraftId, arrivals, departed, returnedFromLive });
  }
  await markUnviewed(tx, changed);
  return {
    created,
    changedDrafts: [...new Set(changedDrafts)],
    draftLinkChanges,
    liveChangedUnder,
    reassigned,
    arrivals,
    movedDocuments,
  };
}

async function draftsWithText(
  tx: DrizzleDb,
  listId: string,
  documentIds: readonly string[],
): Promise<string[]> {
  if (documentIds.length === 0) return [];
  const documents = sql.join(
    documentIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const rows = await tx.execute<{ draft_id: string }>(sql`
    SELECT DISTINCT text.draft_id AS draft_id
    FROM (${pendingText(sql`SELECT id FROM drafts`)}) text
    JOIN tree_node_ids n ON n.id = text.document_id
    WHERE n.list_id = ${listId}::uuid AND text.document_id IN (${documents})`);
  return rows.map((row) => row.draft_id);
}
