import {
  type DocumentId,
  documentPathCandidateNames,
  matchDocumentPath,
  type ProjectId,
  serializeRemovalIdentity,
} from "@meridian/contracts";
import { parseToolAddress, sameMount } from "@meridian/contracts/address";
import { isAgentPackagePath } from "@meridian/contracts/agents";
import {
  type DocumentTrashEntry,
  sourcePathOf,
  type TrashEntryFacts,
} from "@meridian/contracts/protocol";
import { deletionPurgeAt, deletionPurgeCutoff } from "@meridian/contracts/retention";
import type { UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import {
  documentOriginals,
  documents,
  draftTreeNodes,
  projects,
  threads,
  treeLists,
  treeNodes,
  works,
} from "@meridian/database/schema";
import {
  descendantsOf,
  LIVE,
  lastSettlements,
  listRecords,
  pathOf,
  SYSTEM_ACTOR,
  settlementsOf,
  storedKeysOf,
  type TreeWriter,
} from "@meridian/project-tree";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  notExists,
  notInArray,
  or,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { LoroDoc } from "loro-crdt";
import { lineageHasLiveMember } from "../../shared/chat-drafts.js";
import { currentDrizzleDb, runInDrizzleTransaction } from "../../shared/drizzle-transaction.js";
import { findPersonalSpace } from "../../shared/personal-space.js";
import { hasSpaceRole, memberRoleSql, readSpaceRole } from "../../shared/space-membership.js";
import { chatVisibleToSql, spaceMemberSql } from "../../shared/space-visibility.js";
import { type EventSink, emitEvent } from "../observability/index.js";
import { createObjectRelease, type ObjectStorePort } from "../storage/index.js";
import { trashActorsOf } from "./adapters/trash-removals.js";
import { keptDrafts, treeListById } from "./adapters/tree-list-facts.js";
import type { DocumentPurgeDisposal, DocumentTrash } from "./ports/document-trash.js";
import { type TreeList, type TreeListStore, writeKeysForLists } from "./ports/tree-list-store.js";
import {
  type DocumentContentEnd,
  type Released,
  releaseDocumentContent,
} from "./release-document-content.js";
import { retentionHolds } from "./retention-holds.js";
import { listOwnerJoins, ownedByRequestSql, ownerFrom, treeListProjectId } from "./source-owner.js";
import { loadDocumentAddresses } from "./tree-addresses.js";

const DOCUMENT_PURGE_BATCH_LIMIT = 100;
const ENTRY_PAGE = 100;
const sourceProjects = alias(projects, "document_trash_source_projects");
const requestProjects = alias(projects, "document_trash_request_projects");

function trashMember(
  owner: { projectId: SQLWrapper; userId: SQLWrapper },
  projectId: SQLWrapper,
  userId: UserId,
  personalId: ProjectId | undefined,
) {
  return or(
    ownedByRequestSql(
      { projectId: sql`${owner.projectId}`, userId: sql`${owner.userId}` },
      { projectId: sql`${projectId}`, accountId: sql`${userId}::uuid` },
    ),
    personalId ? sql`${owner.projectId} = ${personalId}::uuid` : undefined,
  );
}

function unsettledOn(doc: LoroDoc, nodes: ReadonlySet<string>): string[] {
  const settled = settlementsOf(doc);
  return [
    ...new Set(
      listRecords(doc).flatMap((record) =>
        record.draft !== null &&
        !settled.has(record.id) &&
        (nodes.has(record.node) ||
          ((record.type === "create" || record.type === "move") && nodes.has(record.parent)))
          ? [record.draft]
          : [],
      ),
    ),
  ];
}

export function createDrizzleDocumentTrash(deps: {
  db: Database;
  objectStore: Pick<ObjectStorePort, "delete">;
  eventSink: EventSink;
  purges: DocumentPurgeDisposal;
  collab: DocumentContentEnd;
  tree: Pick<TreeListStore, "read" | "submit">;
}): DocumentTrash {
  const objects = createObjectRelease({
    objectStore: deps.objectStore,
    onFailure(key, error) {
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "context.document-purge",
        name: "object_delete.failed",
        payload: { key, error },
      });
    },
  });

  async function rows(
    projectId: ProjectId,
    userId: UserId,
    filter?: { documentIds?: readonly DocumentId[]; names?: readonly string[] },
  ) {
    const personal = await findPersonalSpace(deps.db, userId);
    const { documentIds, names } = filter ?? {};
    const rows = await currentDrizzleDb(deps.db)
      .select({
        documentId: treeNodes.id,
        name: treeNodes.name,
        trashedAt: sql<Date>`${treeNodes.trashedAt}`.mapWith(treeNodes.trashedAt),
        locationVersion: treeNodes.locationVersion,
        trashedBy: treeNodes.trashedBy,
      })
      .from(treeNodes)
      .innerJoin(documents, eq(documents.id, treeNodes.id))
      .innerJoin(treeLists, eq(treeLists.id, treeNodes.listId))
      .leftJoin(works, eq(works.id, treeLists.workId))
      .leftJoin(threads, eq(threads.id, treeLists.rootThreadId))
      .leftJoin(sourceProjects, eq(sourceProjects.id, treeListProjectId))
      .innerJoin(requestProjects, eq(requestProjects.id, projectId))
      .where(
        and(
          eq(treeNodes.kind, "document"),
          isNotNull(treeNodes.trashRecord),
          isNull(documents.contentPurgedAt),
          or(
            isNull(treeLists.rootThreadId),
            and(
              lineageHasLiveMember(treeLists.rootThreadId),
              chatVisibleToSql(treeListProjectId, userId, {
                visibility: threads.visibility,
                createdByUserId: threads.createdByUserId,
              }),
            ),
          ),
          or(
            isNull(works.id),
            and(
              isNull(works.deletedAt),
              or(eq(works.isNoWork, true), spaceMemberSql(treeListProjectId, userId)),
            ),
          ),
          isNull(sourceProjects.deletedAt),
          isNull(requestProjects.deletedAt),
          trashMember(
            { projectId: treeListProjectId, userId: treeLists.userId },
            requestProjects.id,
            userId,
            personal?.id,
          ),
          sql`${memberRoleSql(requestProjects.id, userId)} is not null`,
          documentIds ? inArray(treeNodes.id, [...documentIds]) : undefined,
          names
            ? or(inArray(treeNodes.name, [...names]), inArray(treeNodes.stem, [...names]))
            : undefined,
        ),
      )
      .orderBy(desc(treeNodes.trashedAt), desc(treeNodes.id));
    const addresses = await loadDocumentAddresses(deps.db, {
      ids: rows.map(({ documentId }) => documentId),
    });
    const byId = new Map(addresses.map((address) => [address.documentId, address]));
    return rows.flatMap((row) => {
      const address = byId.get(row.documentId as DocumentId);
      return address && !isAgentPackagePath(address.scheme, address.path)
        ? [{ ...row, address }]
        : [];
    });
  }

  async function entryRows(projectId: ProjectId, userId: UserId, nodeIds?: readonly string[]) {
    const personal = await findPersonalSpace(deps.db, userId);
    const rows = await currentDrizzleDb(deps.db).execute<{
      id: string;
      trash_record: string;
      listId: string;
      trashed_at: Date | string;
      location_version: string;
      trashed_by: string | null;
    }>(sql`
      SELECT t.id::text AS id, t.trash_record, t.list_id::text AS "listId",
        t.trashed_at, t.location_version, t.trashed_by
      FROM ${treeNodes} t
        LEFT JOIN ${documents} d ON d.id = t.id
        JOIN tree_lists tl ON tl.id = t.list_id
        ${listOwnerJoins}
        JOIN ${projects} rp ON rp.id = ${projectId}::uuid
      WHERE t.trash_record IS NOT NULL AND t.trashed_at IS NOT NULL
        AND (t.kind IN ('folder', 'mount') OR (t.kind = 'document' AND d.id IS NOT NULL AND d.content_purged_at IS NULL))
        AND (w.id IS NULL OR (w.deleted_at IS NULL AND (w.is_no_work OR ${spaceMemberSql(sql`p.id`, userId)}))) AND p.deleted_at IS NULL
        AND (tl.root_thread_id IS NULL OR (${lineageHasLiveMember(sql`tl.root_thread_id`)}
          AND ${chatVisibleToSql(sql`p.id`, userId, {
            visibility: sql`root.visibility`,
            createdByUserId: sql`root.created_by_user_id`,
          })})) AND rp.deleted_at IS NULL
        AND EXISTS (select 1 from space_members where space_id = rp.id and user_id = ${userId}::uuid)
        AND ${trashMember({ projectId: sql`p.id`, userId: sql`tl.user_id` }, sql`rp.id`, userId, personal?.id)}
        ${nodeIds ? sql`AND ${inArray(sql`t.id`, nodeIds)}` : sql``}
      ORDER BY t.trashed_at DESC, t.id DESC`);
    const roots = new Set<string>();
    const lists = (
      await Promise.all(
        [...new Set(rows.map(({ listId }) => listId))].map((listId) =>
          treeListById(deps.db, listId),
        ),
      )
    ).filter((list) => list !== null);
    if (lists.length) {
      await deps.tree.read({
        lists,
        view: (views) => {
          for (const [index, { writer }] of views.entries()) {
            const list = lists[index];
            const projection = writer.view(LIVE);
            const scheme =
              list?.kind === "account" ? "home" : list?.kind === "project" ? "space" : undefined;
            for (const entry of projection.trash) {
              const node = projection.nodes.get(entry.node);
              if (node && !isAgentPackagePath(scheme, pathOf(projection, node)))
                roots.add(entry.node);
            }
          }
        },
      });
    }
    return rows.filter(({ id }) => roots.has(id));
  }

  const holdsOf = async (ids: readonly DocumentId[], userId: UserId) => {
    const held = new Map<DocumentId, Array<{ id: string; name: string }>>();
    if (ids.length === 0) return held;
    const pending = await currentDrizzleDb(deps.db).execute<{
      document_id: string;
      id: string | null;
      name: string | null;
    }>(sql`
      SELECT DISTINCT p.document_id::text,
             visible.id, visible.name
      FROM (${retentionHolds(ids)}) p
      JOIN drafts d ON d.id = p.draft_id
      LEFT JOIN LATERAL (
        SELECT w.id::text AS id, w.name AS name
        FROM drafts readable
        JOIN ${works} w ON w.id = readable.work_id
        WHERE readable.id = d.id AND ${spaceMemberSql(sql`readable.project_id`, userId)}
      ) visible ON true
      ORDER BY p.document_id::text, 3, 2
    `);
    for (const row of pending) {
      const documentId = row.document_id as DocumentId;
      const retaining = held.get(documentId) ?? [];
      if (row.id && row.name !== null) retaining.push({ id: row.id, name: row.name });
      held.set(documentId, retaining);
    }
    return held;
  };

  const retentionOf = (
    trashedAt: Date,
    works: Array<{ id: string; name: string }> | undefined,
  ): DocumentTrashEntry["retention"] =>
    works
      ? { kind: "held", works }
      : { kind: "scheduled", purgeAt: deletionPurgeAt(trashedAt).toISOString() };

  const entries = async (
    result: Awaited<ReturnType<typeof rows>>,
    userId: UserId,
  ): Promise<DocumentTrashEntry[]> => {
    const ids = result.map(({ documentId }) => documentId as DocumentId);
    const [held, actorOf] = await Promise.all([
      holdsOf(ids, userId),
      trashActorsOf(
        deps.db,
        result.map((row) => row.trashedBy),
      ),
    ]);

    return result.flatMap((row): DocumentTrashEntry[] => {
      const documentId = row.documentId as DocumentId;
      const { address } = row;
      if (!row.trashedAt) return [];
      return [
        {
          documentId,
          name: row.name,
          scheme: address.scheme,
          formerPath: address.path,
          removal: serializeRemovalIdentity({
            time: row.trashedAt,
            locationVersion: row.locationVersion,
          }),
          actor: actorOf(row.trashedBy),
          retention: retentionOf(row.trashedAt, held.get(documentId)),
        },
      ];
    });
  };

  async function listEntries(projectId: ProjectId, userId: UserId): Promise<TrashEntryFacts[]> {
    const roots = await entryRows(projectId, userId);
    if (roots.length === 0) return [];
    const taken = await currentDrizzleDb(deps.db).execute<{ trash_record: string; id: string }>(sql`
      SELECT t.trash_record, t.id::text AS id
      FROM ${treeNodes} t JOIN ${documents} d ON d.id = t.id
      WHERE t.kind = 'document' AND d.content_purged_at IS NULL
        AND t.trash_record IN (${sql.join(
          roots.map((root) => sql`${root.trash_record}`),
          sql`, `,
        )})`);
    const documentsOf = new Map<string, DocumentId[]>();
    for (const row of taken)
      documentsOf.set(row.trash_record, [
        ...(documentsOf.get(row.trash_record) ?? []),
        row.id as DocumentId,
      ]);
    const held = await holdsOf(
      taken.map((row) => row.id as DocumentId),
      userId,
    );
    const actorOf = await trashActorsOf(
      deps.db,
      roots.map((root) => root.trashed_by),
    );
    return roots.map((root) => {
      const trashedAt = new Date(root.trashed_at);
      const holds = (documentsOf.get(root.trash_record) ?? []).flatMap((id) => {
        const works = held.get(id);
        return works ? [works] : [];
      });
      const works = holds.length
        ? [...new Map(holds.flat().map((work) => [work.id, work])).values()]
        : undefined;
      return {
        nodeId: root.id,
        removal: serializeRemovalIdentity({
          time: trashedAt,
          locationVersion: BigInt(root.location_version),
        }),
        actor: actorOf(root.trashed_by),
        retention: retentionOf(trashedAt, works),
      };
    });
  }

  /**
   * Empties one Trash entry: a `purge` record naming the delete, then the content of the
   * documents it took. The whole subtree goes in one submission (a folder purged while a child's
   * row stands fails the deferred foreign key). A Work hold or a standing descendant
   * outside the entry leaves it in Trash.
   *
   * What holds a document is asked before the purge, under the list owner's write key: the purge removes the
   * rows the question reads. The first submission makes nothing (a read under the key, which the
   * transaction keeps), the second purges.
   */
  type PurgeRefusal = "gone" | "standing" | "held";

  async function purgeEntry(
    list: TreeList,
    deleteId: string,
    confirmedNode?: string,
    caller?: { projectId: ProjectId; userId: UserId },
  ): Promise<Released | PurgeRefusal> {
    return runInDrizzleTransaction(
      deps.db,
      {
        label: "trash.purge_entry",
        writeKeys: writeKeysForLists(
          caller ? [list, { kind: "project", projectId: caller.projectId }] : [list],
        ),
      },
      async () => {
        if (caller) {
          const role = await readSpaceRole(deps.db, caller.projectId, caller.userId);
          if (!hasSpaceRole(role, "edit")) return "gone";
          if (list.kind === "lineage-scratch") {
            const [root] = await currentDrizzleDb(deps.db)
              .select({ userId: threads.createdByUserId })
              .from(threads)
              .where(eq(threads.id, list.rootThreadId));
            if (root?.userId !== caller.userId) return "gone";
          }
        }
        const { result: taken } = await deps.tree.submit({
          lists: [list],
          make: ([{ writer }]) => {
            const view = writer.view(LIVE);
            const entry = view.trash.find((each) =>
              confirmedNode === undefined
                ? each.id === deleteId || each.from === deleteId
                : each.id === deleteId && each.node === confirmedNode,
            );
            if (!entry) return "gone" as const;
            const nodes = new Set([entry.node, ...entry.cascade]);
            const standing = [...nodes].some((id) =>
              descendantsOf(view, id).some(
                (below) => !nodes.has(below) && !view.nodes.get(below)?.purged,
              ),
            );
            if (standing) return "standing" as const;
            return {
              entry: { id: entry.id, node: entry.node },
              nodes: [...nodes],
              unsettled: unsettledOn(writer.doc, nodes),
              documentIds: [...nodes].filter((id) => {
                const kind = view.nodes.get(id)?.kind;
                return kind === "document" || kind === "file";
              }) as DocumentId[],
            };
          },
        });
        if (typeof taken === "string") return taken;
        if ((await keptDrafts(deps.db, taken.unsettled)).size) return "held";
        if ((await deps.purges.settle(taken.documentIds)) === "pending") return "held";
        const originals = await originalsOf(taken.documentIds);
        const {
          result: { purgedOriginals, stored },
        } = await deps.tree.submit({
          lists: [list],
          make: ([{ writer }]) => {
            // The records admitted since the first submission may have put a node inside:
            // the purge names exactly what this one found, and the replay rescues the rest.
            writer.purge(SYSTEM_ACTOR, taken.entry, taken.nodes);
            const purgedOriginals = purgeOriginals(writer, originals);
            return {
              purgedOriginals,
              stored: storedKeysOf(writer.doc, [...taken.documentIds, ...purgedOriginals]),
            };
          },
        });
        return releaseDocumentContent(
          deps.db,
          deps.collab,
          [...taken.documentIds, ...purgedOriginals],
          stored,
        );
      },
    );
  }

  async function originalsOf(documentIds: readonly DocumentId[]): Promise<DocumentId[]> {
    if (documentIds.length === 0) return [];
    const ids = [...documentIds];
    const other = alias(documentOriginals, "other_document_originals");
    const rows = await currentDrizzleDb(deps.db)
      .selectDistinct({ originalDocumentId: documentOriginals.originalDocumentId })
      .from(documentOriginals)
      .where(
        and(
          inArray(documentOriginals.documentId, ids),
          notExists(
            currentDrizzleDb(deps.db)
              .select({ one: sql`1` })
              .from(other)
              .innerJoin(documents, eq(documents.id, other.documentId))
              .where(
                and(
                  eq(other.originalDocumentId, documentOriginals.originalDocumentId),
                  notInArray(other.documentId, ids),
                  isNull(documents.contentPurgedAt),
                ),
              ),
          ),
        ),
      );
    return rows.map(({ originalDocumentId }) => originalDocumentId);
  }

  /**
   * Purges each original that still stands alone in this list and names the ones it purged:
   * only those have their content released. One trashed with its folder waits for that entry.
   */
  function purgeOriginals(writer: TreeWriter, originalIds: readonly DocumentId[]): DocumentId[] {
    const purged: DocumentId[] = [];
    for (const originalId of originalIds) {
      const view = writer.view(LIVE);
      const node = view.nodes.get(originalId);
      if (!node || node.purged) continue;
      const entry = node.trashed
        ? view.trash.find((each) => each.node === originalId)
        : writer.delete(LIVE, SYSTEM_ACTOR, originalId);
      if (!entry) continue;
      writer.purge(SYSTEM_ACTOR, { id: entry.id, node: entry.node }, [originalId]);
      purged.push(originalId);
    }
    return purged;
  }

  /**
   * The Trash entries whose nodes have all been in Trash since `cutoff`, oldest first. The page
   * key is the database's own text of the time: a JS date would drop its microseconds and the
   * same entry would come back as the next page.
   */
  async function dueEntries(cutoff: Date, after: { at: string; id: string } | undefined) {
    const rowsDue = await currentDrizzleDb(deps.db).execute<{
      deleteId: string;
      sourceId: string;
      at: string;
    }>(sql`
      SELECT t.trash_record AS "deleteId", t.list_id::text AS "sourceId",
        min(t.trashed_at)::text AS "at"
      FROM tree_nodes t
        JOIN tree_lists tl ON tl.id = t.list_id
        ${listOwnerJoins}
      WHERE t.trash_record IS NOT NULL
      GROUP BY t.list_id, t.trash_record, p.deleted_at
      HAVING max(t.trashed_at) <= ${cutoff.toISOString()}::timestamptz
        AND p.deleted_at IS NULL
        ${after ? sql`AND (min(t.trashed_at), t.trash_record) > (${after.at}::timestamptz, ${after.id})` : sql``}
      ORDER BY min(t.trashed_at), t.trash_record
      LIMIT ${ENTRY_PAGE}`);
    return (
      await Promise.all(
        rowsDue.map(async (row) => {
          const list = await treeListById(deps.db, row.sourceId);
          return list && { deleteId: row.deleteId, at: row.at, list };
        }),
      )
    ).filter((entry) => entry !== null);
  }

  async function purgeUnviewed(
    documentId: DocumentId,
    list: TreeList,
    cutoff: Date,
  ): Promise<Released | null> {
    const writeKeys = writeKeysForLists([list]);
    const tx = () => currentDrizzleDb(deps.db);
    return runInDrizzleTransaction(
      deps.db,
      { label: "trash.purge_unviewed", writeKeys },
      async () => {
        // Its owner's list holds its create (no view shows it, so nothing moved it to another
        // list) and is the one an Undo of the Discard reshows it from: a read of what is still
        // unsettled, under the list owner's write key.
        const { result: unsettled } = await deps.tree.submit({
          lists: [list],
          make: ([{ writer }]) => unsettledOn(writer.doc, new Set([documentId])),
        });
        if ((await keptDrafts(deps.db, unsettled)).size) return null;
        const [still] = await tx()
          .select({ id: documents.id })
          .from(documents)
          .where(and(eq(documents.id, documentId), unviewedBefore(cutoff)))
          .limit(1);
        if (!still) return null;
        if ((await deps.purges.settle([documentId])) === "pending") return null;
        const originals = await originalsOf([documentId]);
        // The list that holds its create says the content is gone: the browsers keeping a copy
        // of a Discarded document delete it on this record, the one fact they can trust.
        const {
          result: { purgedOriginals, stored },
        } = await deps.tree.submit({
          lists: [list],
          make: (copies) => {
            const purged = new Set<DocumentId>();
            const stored = new Set<string>();
            for (const { writer } of copies) {
              const create = listRecords(writer.doc).find(
                (record) => record.type === "create" && record.node === documentId,
              );
              if (create)
                writer.purge(
                  "system",
                  {
                    id: lastSettlements(writer.doc).get(create.id)?.command ?? create.id,
                    node: documentId,
                  },
                  [documentId],
                );
              const originalsPurged = purgeOriginals(writer, originals);
              for (const id of originalsPurged) purged.add(id);
              for (const key of storedKeysOf(writer.doc, [documentId, ...originalsPurged]))
                stored.add(key);
            }
            return { purgedOriginals: [...purged], stored: [...stored] };
          },
        });
        return releaseDocumentContent(
          deps.db,
          deps.collab,
          [documentId, ...purgedOriginals],
          [...stored],
        );
      },
    );
  }

  function unviewedBefore(cutoff: Date) {
    return and(
      isNull(documents.contentPurgedAt),
      lte(documents.inNoViewSince, cutoff),
      notExists(
        currentDrizzleDb(deps.db)
          .select({ one: sql`1` })
          .from(treeNodes)
          .where(eq(treeNodes.id, documents.id)),
      ),
      notExists(
        currentDrizzleDb(deps.db)
          .select({ one: sql`1` })
          .from(draftTreeNodes)
          .where(eq(draftTreeNodes.id, documents.id)),
      ),
    );
  }

  async function isolated<T>(id: string, run: () => Promise<T>): Promise<T | "failed"> {
    try {
      return await run();
    } catch (error) {
      emitEvent(deps.eventSink, {
        level: "error",
        source: "context.document-purge",
        name: "purge.failed",
        payload: { id, error },
      });
      return "failed";
    }
  }

  return {
    async retained(projectId, documentIds, userId): Promise<ReadonlySet<DocumentId>> {
      if (documentIds.length === 0) return new Set();
      const found = await rows(projectId, userId, { documentIds });
      return new Set(found.map(({ documentId }) => documentId as DocumentId));
    },
    async retainedAtUris(projectId, uris, userId, scope): Promise<ReadonlyMap<string, DocumentId>> {
      const result = new Map<string, DocumentId>();
      const requested = uris.flatMap((uri) => {
        const parsed = parseToolAddress(uri);
        return parsed && sourcePathOf(parsed)?.path ? [{ uri, ...parsed }] : [];
      });
      if (requested.length === 0) return result;
      const names = new Set(requested.flatMap(({ path }) => documentPathCandidateNames(path)));
      const found = await rows(projectId, userId, { names: [...names] });
      const trashed = found.map(({ address }) => ({
        address,
        mount: parseToolAddress(address.uri)?.mount ?? null,
      }));
      for (const item of requested) {
        const inMount = trashed.filter(({ address, mount }) => {
          if (item.mount.kind === "space")
            return (
              address.scheme === "space" &&
              address.owner.kind === "project" &&
              address.owner.projectId === projectId
            );
          if (item.mount.kind === "home") return address.scheme === "home";
          if (item.mount.kind !== "scratch" || address.scheme !== "scratch") return false;
          if (item.mount.owner) return mount !== null && sameMount(mount, item.mount);
          return scope?.rootThreadId
            ? address.rootThreadId === scope.rootThreadId
            : Boolean(scope?.workId) && address.workId === scope?.workId;
        });
        const match = matchDocumentPath(inMount, item.path, ({ address }) => address.path);
        if (match) result.set(item.uri, match.address.documentId);
      }
      return result;
    },
    list: listEntries,
    async read(projectId, documentId, userId): Promise<DocumentTrashEntry | null> {
      return (
        (await entries(await rows(projectId, userId, { documentIds: [documentId] }), userId))[0] ??
        null
      );
    },
    async wasPurged(projectId, documentId, userId): Promise<boolean> {
      const personal = await findPersonalSpace(deps.db, userId);
      const [row] = await currentDrizzleDb(deps.db)
        .select({ id: documents.id })
        .from(documents)
        .innerJoin(requestProjects, eq(requestProjects.id, projectId))
        .where(
          and(
            eq(documents.id, documentId),
            sql`${memberRoleSql(requestProjects.id, userId)} is not null`,
            isNull(requestProjects.deletedAt),
            isNotNull(documents.contentPurgedAt),
            trashMember(
              { projectId: documents.projectId, userId: documents.userId },
              requestProjects.id,
              userId,
              personal?.id,
            ),
          ),
        )
        .limit(1);
      return row !== undefined;
    },
    async empty(projectId, requested, userId) {
      const confirmed = new Map(requested.map(({ nodeId, deleteId }) => [nodeId, deleteId]));
      const purgedNodeIds: string[] = [];
      let failed = 0;
      if (confirmed.size === 0) return { purgedNodeIds, failed };
      let remaining = (await entryRows(projectId, userId, [...confirmed.keys()]))
        .filter((entry) => confirmed.get(entry.id) === entry.trash_record)
        .reverse();
      while (remaining.length > 0) {
        const deferred: typeof remaining = [];
        for (const entry of remaining) {
          const result = await isolated(entry.trash_record, async () => {
            const list = await treeListById(deps.db, entry.listId);
            return list
              ? purgeEntry(list, entry.trash_record, entry.id, { projectId, userId })
              : "gone";
          });
          if (result === "failed") failed += 1;
          else if (result === "standing") deferred.push(entry);
          else if (typeof result !== "string") {
            purgedNodeIds.push(entry.id);
            await objects.storageUrls(result.storageUrls);
          }
        }
        // A separately deleted descendant can block a parent folder until it goes.
        if (deferred.length === remaining.length) break;
        remaining = deferred;
      }
      return { purgedNodeIds, failed };
    },
    async purge(): Promise<number> {
      const cutoff = deletionPurgeCutoff(new Date());
      let count = 0;
      const finish = async (released: Released | null) => {
        if (!released) return;
        count += released.documentIds.length;
        if (released.storageUrls.length) await objects.storageUrls(released.storageUrls);
      };
      let after: { at: string; id: string } | undefined;
      while (count < DOCUMENT_PURGE_BATCH_LIMIT) {
        const due = await dueEntries(cutoff, after);
        const last = due.at(-1);
        if (!last) break;
        after = { at: last.at, id: last.deleteId };
        for (const entry of due) {
          if (count >= DOCUMENT_PURGE_BATCH_LIMIT) break;
          const result = await isolated(entry.deleteId, () =>
            purgeEntry(entry.list, entry.deleteId),
          );
          if (typeof result !== "string") await finish(result);
        }
      }
      while (count < DOCUMENT_PURGE_BATCH_LIMIT) {
        const candidates = await currentDrizzleDb(deps.db)
          .select({ id: documents.id, projectId: documents.projectId, userId: documents.userId })
          .from(documents)
          .where(unviewedBefore(cutoff))
          .orderBy(asc(documents.inNoViewSince), asc(documents.id))
          .limit(DOCUMENT_PURGE_BATCH_LIMIT - count);
        if (candidates.length === 0) break;
        const before = count;
        for (const candidate of candidates) {
          const result = await isolated(candidate.id, () =>
            purgeUnviewed(candidate.id, ownerFrom(candidate), cutoff),
          );
          if (result !== "failed") await finish(result);
        }
        if (count === before) break;
      }
      return count;
    },
  };
}
