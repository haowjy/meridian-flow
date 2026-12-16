import type { ProjectId } from "@meridian/contracts";
import { parseToolAddress, visibleMountedPath } from "@meridian/contracts/address";
import { documentFilenameAt } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { documents, threads, treeLists, works } from "@meridian/database/schema";
import { compareCatalogSiblings } from "@meridian/project-tree";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { chatVisibleToSql, workVisibleToSql } from "../../../shared/space-visibility.js";
import {
  LIVE_TREE,
  loadDocumentAddresses,
  loadFolderAddresses,
  treeListProjectId,
  visibleDocuments,
  visibleFolders,
} from "../../tree/index.js";

type Sibling<Document> = {
  kind: "folder" | "file";
  name: string;
  rank: string | null;
  entryId: string;
  document?: Document;
};

type ExportFolderRow = {
  uri: string;
  path: string;
  scheme: string;
  workId: string | null;
  workName: string | null;
  rootThreadId: string | null;
  chatTitle: string | null;
};

export async function loadLiveProjectExportEntries(
  db: Database,
  projectId: string,
  accountId: string,
) {
  const tx = currentDrizzleDb(db);
  const visibleSource = and(
    or(
      isNull(treeLists.rootThreadId),
      chatVisibleToSql(sql`${projectId}::uuid`, accountId, {
        visibility: threads.visibility,
        createdByUserId: threads.createdByUserId,
        draftId: threads.draftId,
      }),
    ),
    or(
      isNull(treeLists.workId),
      eq(works.isNoWork, true),
      workVisibleToSql(sql`${projectId}::uuid`, accountId),
    ),
  );
  const vd = visibleDocuments(LIVE_TREE);
  const rows = await tx
    .select({
      id: vd.id,
      name: vd.name,
      fileType: vd.fileType,
      storageUrl: vd.storageUrl,
      sizeBytes: vd.sizeBytes,
      sourceId: vd.listId,
      folderId: vd.folderId,
      rank: vd.rank,
      workName: works.name,
      chatTitle: threads.title,
    })
    .from(vd)
    .innerJoin(documents, eq(documents.id, vd.id))
    .innerJoin(treeLists, eq(vd.listId, treeLists.id))
    .leftJoin(works, eq(treeLists.workId, works.id))
    .leftJoin(threads, eq(treeLists.rootThreadId, threads.id))
    .where(and(eq(documents.projectId, projectId as ProjectId), visibleSource));
  const addresses = new Map(
    (await loadDocumentAddresses(db, { ids: rows.map((row) => row.id) }))
      .filter(
        (row) => !row.deleted && row.owner.kind === "project" && row.owner.projectId === projectId,
      )
      .map((row) => [row.documentId, row]),
  );
  const exported = (path: string, mount: string) => mount !== "space" || visibleMountedPath(path);
  const live = rows.flatMap((row) => {
    const address = addresses.get(row.id);
    return address && exported(address.path, address.scheme) ? [{ ...row, address }] : [];
  });

  const vf = visibleFolders(LIVE_TREE);
  const folderRows = await tx
    .select({
      id: vf.id,
      sourceId: vf.listId,
      parentId: vf.parentId,
      name: vf.name,
      rank: vf.rank,
      workName: works.name,
      chatTitle: threads.title,
    })
    .from(vf)
    .innerJoin(treeLists, eq(vf.listId, treeLists.id))
    .leftJoin(works, eq(treeLists.workId, works.id))
    .leftJoin(threads, eq(treeLists.rootThreadId, threads.id))
    .where(and(eq(treeListProjectId, projectId), visibleSource));
  const folderAddresses = new Map(
    (
      await loadFolderAddresses(
        db,
        folderRows.map((row) => row.id),
      )
    )
      .filter(
        (row) => !row.deleted && row.owner.kind === "project" && row.owner.projectId === projectId,
      )
      .map((row) => [row.folderId as string, row]),
  );

  const parentKey = (sourceId: string, folderId: string | null) => `${sourceId}/${folderId ?? ""}`;
  const children = new Map<string, Sibling<(typeof live)[number]>[]>();
  const adopt = (key: string, child: Sibling<(typeof live)[number]>) => {
    const list = children.get(key);
    if (list) list.push(child);
    else children.set(key, [child]);
  };
  for (const row of live) {
    adopt(parentKey(row.sourceId, row.folderId), {
      kind: "file",
      name: row.name,
      rank: row.rank,
      entryId: row.id,
      document: row,
    });
  }
  for (const folder of folderRows) {
    adopt(parentKey(folder.sourceId, folder.parentId), {
      kind: "folder",
      name: folder.name,
      rank: folder.rank,
      entryId: folder.id,
    });
  }

  const ordered: typeof live = [];
  const folders: ExportFolderRow[] = [];
  const folderById = new Map(folderRows.map((row) => [row.id, row]));
  const walk = (sourceId: string, folderId: string | null) => {
    const key = parentKey(sourceId, folderId);
    for (const child of (children.get(key) ?? []).sort(compareCatalogSiblings)) {
      if (child.document) ordered.push(child.document);
      else {
        const address = folderAddresses.get(child.entryId);
        const row = folderById.get(child.entryId);
        if (!address || !row || !exported(address.path, address.scheme)) continue;
        folders.push({
          uri: address.uri.slice(0, -1),
          path: address.path.slice(0, -1),
          scheme: address.scheme,
          workId: address.workId,
          workName: row.workName,
          rootThreadId: address.rootThreadId,
          chatTitle: row.chatTitle,
        });
        walk(sourceId, child.entryId);
      }
    }
  };
  const uriBySource = new Map([
    ...[...folderAddresses.values()].map(
      (row) => [row.listId as string, row.uri.slice(0, -row.path.length)] as const,
    ),
    ...live.map(
      (row) =>
        [row.sourceId as string, row.address.uri.slice(0, -row.address.path.length)] as const,
    ),
  ]);
  const bySourceUri = [...uriBySource].sort(([, left], [, right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  for (const [sourceId] of bySourceUri) walk(sourceId, null);
  return {
    folders,
    documents: ordered.map((row) => {
      const address = parseToolAddress(row.address.uri);
      const parsed = address && documentFilenameAt(address);
      return {
        ...row,
        name: parsed?.ok ? parsed.value.name : row.name,
        extension: parsed?.ok ? parsed.value.extension : "",
      };
    }),
  };
}
