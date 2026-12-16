import type { DocumentId, ProjectId } from "@meridian/contracts";
import type { CatalogScope, ProjectContextAuthority } from "@meridian/contracts/protocol";
import {
  type ProjectContextTreeScheme,
  readSegment,
  sourceAddress,
  splitExtension,
} from "@meridian/contracts/protocol";
import { decodeWorkHandle } from "@meridian/contracts/works";
import type { Database } from "@meridian/database";
import {
  documents as documentsTable,
  projects,
  threads,
  treeLists,
  works,
} from "@meridian/database/schema";
import { eq, inArray, sql } from "drizzle-orm";
import { lineageHasLiveMember } from "../../../shared/draft-owner.js";
import {
  currentDrizzleDb,
  runInRootDrizzleTransaction,
} from "../../../shared/drizzle-transaction.js";
import { memberRoleSql } from "../../../shared/space-membership.js";
import { canViewChat, canViewWork } from "../../../shared/space-visibility.js";
import { isUuid } from "../../../shared/uuid.js";
import { type EventSink, emitEvent } from "../../observability/index.js";
import {
  type CatalogFileRow,
  chatUploadUri,
  contextSpaceMounts,
  type FolderLink,
  LIVE_TREE,
  loadChatUploadRows,
  loadFolderChains,
  mapAuthoritativeFile,
  mountAliasFor,
  placedNodesSql,
  sourceAuthority,
  type TreeView,
  treeListProjectId,
  visibleDocuments,
  visibleFolders,
} from "../../tree/index.js";
import type {
  HeldContextNode,
  PlacedNodes,
  ProjectContextAvailabilityPort,
} from "../ports/project-context-availability.js";

type AvailabilityRow = {
  document: CatalogFileRow & { deleted?: boolean };
  source: typeof treeLists.$inferSelect | null;
  sourceProject: typeof projects.$inferSelect | null;
  work: typeof works.$inferSelect | null;
  ownerThreadRef?: string | null;
  lineageLive?: boolean | null;
};
type AvailabilityIdentity = {
  scope: CatalogScope;
  authority: ProjectContextAuthority;
  scheme: ProjectContextTreeScheme;
  parentPath: string[];
  mountAlias?: string;
};
type IdentityClassification =
  | { kind: "not-visible" }
  | { kind: "inconsistent" }
  | { kind: "valid"; identity: AvailabilityIdentity };

type IdentityFolder = FolderLink;

async function loadIdentityFolderClosure(
  db: Database,
  view: TreeView,
  folderIds: readonly string[],
): Promise<IdentityFolder[]> {
  const chains = await loadFolderChains(db, folderIds as never, view);
  return [...new Map([...chains.values()].flat().map((folder) => [folder.id, folder])).values()];
}

export function classifyAuthoritativeIdentity(input: {
  row: AvailabilityRow;
  requestProjectId: string;
  actorUserId: string;
  foldersById: ReadonlyMap<string, IdentityFolder>;
}): IdentityClassification {
  return classifySourceIdentity({
    ...input,
    row: {
      ...input.row,
      node: {
        parentId: input.row.document.folderId,
        deleted: input.row.document.deleted ?? false,
      },
    },
  });
}

function isOtherSpaceRoot(
  source: typeof treeLists.$inferSelect | null,
  sourceProjectId: ProjectId | undefined,
  requestProjectId: string,
): sourceProjectId is ProjectId {
  return Boolean(
    source &&
      sourceProjectId &&
      sourceProjectId !== requestProjectId &&
      source.workId === null &&
      source.rootThreadId === null &&
      source.userId === null,
  );
}

function classifySourceIdentity(input: {
  row: Omit<AvailabilityRow, "document"> & {
    node: { parentId: string | null; segment?: string; deleted: boolean };
  };
  requestProjectId: string;
  actorUserId: string;
  foldersById: ReadonlyMap<string, IdentityFolder>;
  mounts?: readonly { targetSpaceId: string; alias: string }[];
}): IdentityClassification {
  const { node, source, sourceProject, work } = input.row;
  const projectId = sourceProject?.id;
  const isActorUserSource = source?.userId === input.actorUserId;
  const isMountedSpace =
    isOtherSpaceRoot(source, projectId, input.requestProjectId) &&
    Boolean(input.mounts?.some((mount) => mount.targetSpaceId === projectId));
  if (
    projectId !== input.requestProjectId &&
    work?.projectId !== input.requestProjectId &&
    !isActorUserSource &&
    !isMountedSpace
  )
    return { kind: "not-visible" };
  if (!source) return { kind: "inconsistent" };
  const hasLineageOwnership = source.rootThreadId !== null;
  const hasWorkOwnership = source.workId !== null;
  const scheme = isActorUserSource
    ? "home"
    : hasWorkOwnership || hasLineageOwnership
      ? "scratch"
      : "space";
  let scope: CatalogScope;
  let authority: ProjectContextAuthority;
  if (isMountedSpace && projectId) {
    scope = { kind: "project", projectId };
    authority = { kind: "project", projectId };
  } else if (hasLineageOwnership && projectId && source.rootThreadId && input.row.ownerThreadRef) {
    scope = { kind: "lineage", projectId, rootThreadId: source.rootThreadId };
    authority = {
      kind: "lineage",
      projectId,
      rootThreadId: source.rootThreadId,
      rootThreadRef: input.row.ownerThreadRef,
    };
  } else if (hasWorkOwnership) {
    if (!work || work.projectId !== input.requestProjectId) {
      return { kind: "inconsistent" };
    }
    const workHandle = work.isNoWork ? null : decodeWorkHandle(work.handle);
    if (!work.isNoWork && !workHandle) {
      return { kind: "inconsistent" };
    }
    scope = { kind: "work", projectId: input.requestProjectId, workId: work.id } as never;
    authority = {
      kind: "work",
      projectId: input.requestProjectId,
      workId: work.id,
      workHandle,
    } as never;
  } else if (isActorUserSource) {
    scope = { kind: "user", userId: input.actorUserId } as never;
    authority = { kind: "user", userId: input.actorUserId } as never;
  } else if (scheme === "scratch") {
    return { kind: "inconsistent" };
  } else {
    scope = { kind: "project", projectId: input.requestProjectId } as never;
    authority = { kind: "project", projectId: input.requestProjectId } as never;
  }

  const parentPath: string[] = [];
  const visited = new Set<string>();
  let folderId = node.parentId;
  while (folderId) {
    if (visited.has(folderId)) return { kind: "inconsistent" };
    visited.add(folderId);
    const folder = input.foldersById.get(folderId);
    if (!folder || (!node.deleted && folder.deleted)) {
      return { kind: "inconsistent" };
    }
    parentPath.unshift(folder.segment);
    folderId = folder.parentId;
  }
  if (isMountedSpace && projectId) {
    const fullPath = [...parentPath, ...(node.segment ? [node.segment] : [])].join("/");
    const mountAlias = mountAliasFor(input.mounts, projectId, fullPath);
    if (!mountAlias) return { kind: "not-visible" };
    return { kind: "valid", identity: { scope, authority, scheme, parentPath, mountAlias } };
  }
  return { kind: "valid", identity: { scope, authority, scheme, parentPath } };
}

type SourceFacts = {
  source: typeof treeLists.$inferSelect;
  sourceProject: typeof projects.$inferSelect | null;
  work: typeof works.$inferSelect | null;
  ownerThreadRef: string | null;
  ownerThread: {
    visibility: typeof threads.$inferSelect.visibility;
    createdByUserId: string;
    draftId: typeof threads.$inferSelect.draftId;
  } | null;
  lineageLive: boolean | null;
};

async function loadSourceFacts(
  tx: Database,
  sourceIds: readonly string[],
): Promise<Map<string, SourceFacts>> {
  const ids = [...new Set(sourceIds)];
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({
      source: treeLists,
      sourceProject: projects,
      work: works,
      ownerThreadRef: threads.ref,
      ownerThread: {
        visibility: threads.visibility,
        createdByUserId: threads.createdByUserId,
        draftId: threads.draftId,
      },
      lineageLive: sql<boolean>`CASE WHEN ${treeLists.rootThreadId} IS NOT NULL THEN ${lineageHasLiveMember(treeLists.rootThreadId)} END`,
    })
    .from(treeLists)
    .leftJoin(works, eq(treeLists.workId, works.id))
    .leftJoin(threads, eq(threads.id, treeLists.rootThreadId))
    .leftJoin(projects, eq(projects.id, treeListProjectId))
    .where(inArray(treeLists.id, ids as never));
  return new Map(rows.map((row) => [row.source.id, row]));
}

type PlacedRow = {
  id: string;
  kind: "document" | "folder";
  listId: string;
  parentId: string | null;
  name: string;
  segment: string;
  extension: string;
  fileType: string | null;
  rank: string;
  locationVersion: string;
  deleted: boolean;
};

async function loadPlacedRows(tx: Database, view: TreeView, ids: readonly string[]) {
  const wanted = [...new Set(ids)].filter(isUuid);
  const placed =
    wanted.length === 0
      ? []
      : await tx.execute<PlacedRow>(sql`
          SELECT n.id::text AS id, n.kind, n.list_id::text AS "listId",
            n.parent_id::text AS "parentId", n.name, n.segment, n.extension, n.file_type AS "fileType",
            n.rank, n.location_version::text AS "locationVersion", n.deleted
          FROM ${placedNodesSql(view)} n
          WHERE n.id IN (${sql.join(
            wanted.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`);
  const documentIds = placed.filter((row) => row.kind === "document").map((row) => row.id);
  const stored = new Map(
    (documentIds.length === 0
      ? []
      : await tx
          .select({
            id: documentsTable.id,
            storageUrl: documentsTable.storageUrl,
            mimeType: documentsTable.mimeType,
          })
          .from(documentsTable)
          .where(inArray(documentsTable.id, documentIds as never))
    ).map((row) => [row.id as string, row]),
  );
  const facts = await loadSourceFacts(
    tx,
    placed.map((row) => row.listId),
  );
  const documents: (SourceFacts & { document: CatalogFileRow & { deleted: boolean } })[] = [];
  const folders: (SourceFacts & {
    folder: {
      id: string;
      listId: string;
      parentId: string | null;
      name: string;
      segment: string;
      deleted: boolean;
    };
  })[] = [];
  for (const row of placed) {
    const source = facts.get(row.listId);
    if (!source) continue;
    if (row.kind === "folder") {
      folders.push({
        ...source,
        folder: {
          id: row.id,
          listId: row.listId,
          parentId: row.parentId,
          name: row.name,
          segment: row.segment,
          deleted: row.deleted,
        },
      });
      continue;
    }
    const content = stored.get(row.id);
    if (!content || !row.fileType) continue;
    documents.push({
      ...source,
      document: {
        id: row.id,
        listId: row.listId,
        folderId: row.parentId,
        name: row.name,
        segment: row.segment,
        extension: row.extension,
        fileType: row.fileType,
        storageUrl: content.storageUrl,
        mimeType: content.mimeType,
        rank: row.rank,
        locationVersion: BigInt(row.locationVersion),
        deleted: row.deleted,
      },
    });
  }
  return { documents, folders };
}

async function readPlacedNodes(
  db: Database,
  eventSink: EventSink | undefined,
  input: {
    projectId: ProjectId;
    documentIds?: readonly string[];
    folderIds?: readonly string[];
    view?: TreeView;
  },
  actor: { userId: string },
): Promise<PlacedNodes> {
  const view = input.view ?? LIVE_TREE;
  const documentIds = [...new Set(input.documentIds ?? [])].filter(isUuid);
  const folderIds = [...new Set(input.folderIds ?? [])].filter(isUuid);
  const out: PlacedNodes = { documents: new Map(), folders: new Map(), inconsistent: new Set() };
  return runInRootDrizzleTransaction(
    db,
    async () => {
      const tx = currentDrizzleDb(db) as Database;
      const [requestProject] = await tx
        .select({ role: memberRoleSql(projects.id, actor.userId), deletedAt: projects.deletedAt })
        .from(projects)
        .where(eq(projects.id, input.projectId))
        .limit(1);
      if (!requestProject?.role) {
        throw new Error("Project not found");
      }
      if (requestProject.deletedAt || documentIds.length + folderIds.length === 0) return out;

      for (const row of await loadChatUploadRows(tx, { ids: documentIds })) {
        if (
          row.projectId !== input.projectId ||
          row.hidden ||
          row.contentPurgedAt ||
          !canViewChat({ role: requestProject.role, userId: actor.userId }, row)
        )
          continue;
        const scope = { kind: "chat" as const, projectId: row.projectId, chatId: row.chatId };
        out.documents.set(row.documentId, {
          authority: { ...scope, chatRef: row.chatRef },
          entry: mapAuthoritativeFile({
            document: {
              id: row.documentId,
              listId: row.chatId,
              folderId: null,
              name: readSegment(row.path).name,
              segment: row.path,
              extension: splitExtension(readSegment(row.path).name).extension,
              fileType: row.filetype,
              storageUrl: row.storageUrl,
              mimeType: row.mimeType,
              rank: null,
            },
            scheme: "uploads",
            scope,
            workId: null,
            workHandle: null,
            parentPath: [],
            ownerThreadRef: row.chatRef,
            chatOwned: true,
          }),
        });
      }
      const vd = visibleDocuments(view);
      const vf = visibleFolders(view);
      const documentRows =
        documentIds.length === 0
          ? []
          : await tx
              .select()
              .from(vd)
              .where(inArray(vd.id, documentIds as never));
      const folderRows =
        folderIds.length === 0
          ? []
          : await tx
              .select()
              .from(vf)
              .where(inArray(vf.id, folderIds as never));
      const facts = await loadSourceFacts(tx, [
        ...documentRows.map((row) => row.listId),
        ...folderRows.map((row) => row.listId),
      ]);
      const foldersById = new Map(
        (
          await loadIdentityFolderClosure(tx, view, [
            ...documentRows.flatMap((row) => (row.folderId ? [row.folderId] : [])),
            ...folderRows.map((row) => row.id),
          ])
        ).map((folder) => [folder.id, folder]),
      );
      const needsMountResolution = [...facts.values()].some((row) =>
        isOtherSpaceRoot(row.source, row.sourceProject?.id, input.projectId),
      );
      const mounts = needsMountResolution
        ? await contextSpaceMounts(tx, input.projectId, actor.userId)
        : undefined;
      const live = (row: SourceFacts) =>
        (!row.ownerThread ||
          canViewChat({ role: requestProject.role, userId: actor.userId }, row.ownerThread)) &&
        (!row.work || row.work.isNoWork || canViewWork(requestProject.role)) &&
        row.lineageLive !== false &&
        !row.work?.deletedAt &&
        !row.sourceProject?.deletedAt;
      const classify = (row: SourceFacts, parentId: string | null, segment: string) =>
        classifySourceIdentity({
          row: { ...row, node: { parentId, segment, deleted: false } },
          requestProjectId: input.projectId,
          actorUserId: actor.userId,
          foldersById,
          mounts,
        });

      for (const row of documentRows) {
        const source = facts.get(row.listId);
        if (!source) continue;
        const classification = classify(source, row.folderId, row.segment);
        if (classification.kind === "not-visible") continue;
        const inconsistent = () => {
          out.inconsistent.add(row.id);
          if (eventSink) {
            emitEvent(eventSink, {
              level: "error",
              source: "context-availability",
              name: "ProjectContextIdentityInconsistent",
              payload: { documentId: row.id, projectId: input.projectId },
            });
          }
        };
        if (classification.kind === "inconsistent") {
          inconsistent();
          continue;
        }
        if (!live(source)) continue;
        const { scope, authority, scheme, parentPath, mountAlias } = classification.identity;
        try {
          out.documents.set(row.id, {
            authority,
            entry: mapAuthoritativeFile({
              document: row,
              scope,
              scheme,
              workId: source.work?.id ?? null,
              workHandle: source.work && !source.work.isNoWork ? source.work.handle : null,
              parentPath,
              ownerThreadRef: source.ownerThreadRef,
              mountAlias,
            }),
          });
        } catch {
          inconsistent();
        }
      }
      for (const row of folderRows) {
        const source = facts.get(row.listId);
        if (!source) continue;
        const classification = classify(source, row.parentId, row.segment);
        if (classification.kind !== "valid" || !live(source)) continue;
        const { scope, scheme, parentPath, mountAlias } = classification.identity;
        const path = [...parentPath, row.segment];
        out.folders.set(row.id, {
          entry: {
            kind: "folder",
            entryId: row.id,
            sourceId: row.listId,
            parentId: row.parentId ?? row.listId,
            scope,
            name: row.name,
            path,
            uri: sourceAddress(
              scheme,
              path.join("/"),
              sourceAuthority(
                scheme,
                source.work?.id ?? null,
                source.work && !source.work.isNoWork ? source.work.handle : null,
                source.ownerThreadRef,
                false,
                mountAlias,
              ),
            ).normalized,
            hasChildren: true,
          },
        });
      }
      return out;
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

export function createDrizzleProjectContextAvailability(
  db: Database,
  eventSink?: EventSink,
): ProjectContextAvailabilityPort {
  return {
    placed: (input, actor) => readPlacedNodes(db, eventSink, input, actor),

    held(input, actor) {
      return resolveHeldContextNode({
        db,
        projectId: input.projectId,
        userId: actor.userId,
        node: input.node,
        ...(input.inTrash ? { inTrash: true } : {}),
      });
    },
  };
}

export async function resolveHeldFolderUri(
  db: Database,
  projectId: string,
  userId: string,
  folderId: string,
  view: TreeView = LIVE_TREE,
): Promise<string | null> {
  const held = await resolveHeldContextNode({
    db,
    projectId: projectId as ProjectId,
    userId,
    node: { kind: "folder", id: folderId },
    inTrash: true,
    view,
  });
  return held?.kind === "held" ? held.address.uri : null;
}

async function resolveHeldContextNode(input: {
  db: Database;
  projectId: ProjectId;
  userId: string;
  node: { kind: "document"; id: DocumentId } | { kind: "folder"; id: string };
  inTrash?: boolean;
  view?: TreeView;
}): Promise<HeldContextNode | null> {
  const view = input.view ?? LIVE_TREE;
  if (!isUuid(input.node.id) || !isUuid(input.projectId)) return null;
  const tx = currentDrizzleDb(input.db) as Database;
  const [project] = await tx
    .select({ role: memberRoleSql(projects.id, input.userId) })
    .from(projects)
    .where(eq(projects.id, input.projectId));
  if (!project?.role) return null;
  if (input.node.kind === "document") {
    const [upload] = await loadChatUploadRows(tx, { ids: [input.node.id] });
    if (upload) {
      if (
        upload.projectId !== input.projectId ||
        !canViewChat({ role: project.role, userId: input.userId }, upload)
      )
        return null;
      if (upload.hidden || upload.projectDeletedAt || upload.contentPurgedAt)
        return { kind: "unreachable" };
      return {
        kind: "held",
        address: {
          id: upload.documentId,
          scheme: "uploads",
          path: upload.path,
          name: readSegment(upload.path).name,
          workId: null,
          uri: chatUploadUri(upload.chatRef, upload.path),
        },
      };
    }
  }
  const placed = await loadPlacedRows(tx, view, [input.node.id]);
  const found =
    input.node.kind === "document"
      ? placed.documents.map((row) => ({
          ...row,
          name: row.document.name,
          segment: row.document.segment,
          parentId: row.document.folderId,
          deleted: row.document.deleted,
        }))[0]
      : placed.folders.map((row) => ({
          ...row,
          name: row.folder.name,
          segment: row.folder.segment,
          parentId: row.folder.parentId,
          deleted: row.folder.deleted,
        }))[0];
  if (
    !found ||
    (found.ownerThread &&
      !canViewChat({ role: project.role, userId: input.userId }, found.ownerThread)) ||
    (found.work && !found.work.isNoWork && !canViewWork(project.role))
  )
    return null;
  const foldersById = new Map(
    (await loadIdentityFolderClosure(tx, view, found.parentId ? [found.parentId] : [])).map(
      (folder) => [folder.id, folder],
    ),
  );
  const classification = classifySourceIdentity({
    row: {
      source: found.source,
      sourceProject: found.sourceProject,
      work: found.work,
      ownerThreadRef: found.ownerThreadRef,
      node: { parentId: found.parentId, deleted: false },
    },
    requestProjectId: input.projectId,
    actorUserId: input.userId,
    foldersById,
  });
  if (classification.kind === "not-visible") return null;
  // Only after the fence: another project's deleted node must not read as `unreachable`.
  if (
    (found.deleted && !input.inTrash) ||
    found.lineageLive === false ||
    found.work?.deletedAt ||
    found.sourceProject?.deletedAt
  ) {
    return { kind: "unreachable" };
  }
  if (classification.kind !== "valid") return { kind: "unreachable" };
  const { scheme, parentPath } = classification.identity;
  const path = [...parentPath, found.segment].join("/");
  return {
    kind: "held",
    ...(found.deleted ? { inTrash: true as const } : {}),
    address: {
      id: input.node.id,
      scheme,
      path,
      name: found.name,
      workId: found.work?.id ?? null,
      uri: sourceAddress(
        scheme,
        path,
        sourceAuthority(
          scheme,
          found.work?.id ?? null,
          found.work && !found.work.isNoWork ? found.work.handle : null,
          found.ownerThreadRef,
        ),
      ).normalized,
    },
  };
}
