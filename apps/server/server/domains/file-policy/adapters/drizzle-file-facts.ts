import type { DraftId } from "@meridian/contracts";
import { mountMode, visibleMountedPath } from "@meridian/contracts/address";
import { isProjectContextTreeScheme, sourceMount } from "@meridian/contracts/protocol";
import type {
  DocumentId,
  FolderId,
  ProjectId,
  ThreadId,
  TreeListId,
  UserId,
  WorkId,
} from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { drafts, projects, threads, treeLists, works } from "@meridian/database/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  draftOwnerSql,
  lineageHasLiveMember,
  ownerOfColumns,
} from "../../../shared/draft-owner.js";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { isUuid } from "../../../shared/uuid.js";
import type { TreeOwner } from "../../tree/index.js";
import {
  contextSpaceMounts,
  createTreeReader,
  LIVE_TREE,
  listIdOf,
  loadChatUploadRows,
  ownerFrom,
  resolveSpaceMount,
  type TreeView,
  treeListProjectId,
} from "../../tree/index.js";
import {
  type FileDraftOwnerFacts,
  type FileFacts,
  type FileMount,
  type FileNode,
  type FileOwnerRef,
  type FileThreadOwner,
  type FileWorkFacts,
  ownerNode,
} from "../domain/types.js";
import type { FileFactsPort, FileFactsRequest } from "../ports/file-facts.js";

type WorkRow = {
  id: WorkId;
  projectId: ProjectId;
  handle: string | null;
  isNoWork: boolean;
  archivedAt: Date | null;
  deletedAt: Date | null;
};

type FolderRow = { id: FolderId; deleted: boolean };

export function createDrizzleFileFacts(db: Database): FileFactsPort {
  const viewForOwner = (draftId?: DraftId): TreeView =>
    draftId ? { kind: "draft", draftId: draftId } : { kind: "live" };
  async function load(request: FileFactsRequest): Promise<FileFacts | null> {
    const target = request.target;
    const draftOwnerId = target.kind === "draft" ? target.draftId : request.draftOwner;
    const view = viewForOwner(draftOwnerId);
    let base: BaseFacts | null;
    let survivingDraft = false;
    if (target.through) {
      const found = await loadMounted(db, request, view);
      base = found?.base ?? null;
      survivingDraft = found?.survivingDraft ?? false;
    } else if (target.kind === "container") {
      base = await loadContainer(db, target.mount, target.owner);
    } else {
      const found = (
        await loadDocuments(db, [target.documentId], view, {
          includeTreeDeletion: target.kind !== "restore",
        })
      ).get(target.documentId);
      base = found?.base ?? null;
      survivingDraft = found?.survivingDraft ?? false;
    }
    if (!base) return null;
    const facts: FileFacts = { ...base, target };
    if (draftOwnerId === undefined) return facts;
    if (facts.mount.mode !== "draftable") return target.kind === "draft" ? null : facts;
    const draftOwner = await readDraftOwner(db, draftOwnerId);
    if (draftOwner && target.through && target.through.spaceId !== draftOwner.projectId)
      return null;
    if (
      draftOwner &&
      !target.through &&
      facts.owner.kind === "project" &&
      facts.owner.projectId !== draftOwner.projectId
    ) {
      const targetProjectId = facts.owner.projectId;
      const mounts = request.accountId
        ? await contextSpaceMounts(db, draftOwner.projectId, request.accountId)
        : [];
      const editable = mounts.some(
        (mount) => mount.targetSpaceId === targetProjectId && mount.writable,
      );
      if (!editable) facts.mount = { ...facts.mount, mode: "read" };
    }
    return {
      ...facts,
      draftOwner: draftOwner?.facts ?? missingOwner(draftOwnerId),
      ...(draftOwner && facts.deleted && survivingDraft ? { survivingDraft: true } : {}),
    };
  }

  return {
    load,
    async loadList(documentIds, draftOwnerId, draftViews) {
      const ids = [...new Set(documentIds)].filter(isUuid);
      const out = new Map<DocumentId, FileFacts>();
      if (ids.length === 0) return out;
      const defaultView = viewForOwner(draftOwnerId);
      const groups = new Map<string, { view: TreeView; ids: DocumentId[] }>();
      for (const id of ids) {
        const view = draftViews?.get(id) ?? defaultView;
        const key = view.kind === "live" ? "live" : view.draftId;
        const group = groups.get(key);
        if (group) group.ids.push(id);
        else groups.set(key, { view, ids: [id] });
      }
      for (const { view, ids } of groups.values()) {
        const ownerId = view.kind === "draft" ? (view.draftId as DraftId) : draftOwnerId;
        const draftOwner = ownerId === undefined ? undefined : await readDraftOwner(db, ownerId);
        for (const [documentId, { base, survivingDraft }] of await loadDocuments(db, ids, view, {
          includeTreeDeletion: true,
        })) {
          const target = { kind: "document", documentId } as const;
          const facts: FileFacts = { ...base, target };
          if (ownerId === undefined || facts.mount.mode !== "draftable") {
            out.set(documentId, facts);
            continue;
          }
          out.set(documentId, {
            ...facts,
            draftOwner: draftOwner?.facts ?? missingOwner(ownerId),
            ...(draftOwner && facts.deleted && survivingDraft ? { survivingDraft: true } : {}),
          });
        }
      }
      return out;
    },
  };
}

type BaseFacts = Omit<FileFacts, "target" | "draftOwner">;

async function loadMounted(
  db: Database,
  { target, accountId }: FileFactsRequest,
  view: TreeView,
): Promise<{ base: BaseFacts; survivingDraft: boolean } | null> {
  const through = target.through;
  if (!through || !accountId || !visibleMountedPath(through.path)) return null;
  const binding = await resolveSpaceMount(db, through.spaceId, accountId, through.alias);
  if (!binding) return null;
  const mode = binding.writable ? "draftable" : "read";
  const mount = {
    kind: binding.targetSpaceId === through.spaceId ? "space" : "mount",
    mode,
  } as const;
  const owner = { scope: "project", projectId: binding.targetSpaceId } as const;
  if (target.kind === "container") {
    const base = await loadContainer(db, mount, owner);
    return base && { base: { ...base, mountNodeId: binding.nodeId }, survivingDraft: false };
  }
  const tree = createTreeReader(db);
  const found = await tree.findById(mode === "draftable" ? view : LIVE_TREE, target.documentId);
  if (found.kind !== "found" || !visibleMountedPath(found.document.path)) return null;
  const loaded = (
    await loadDocuments(db, [target.documentId], mode === "draftable" ? view : LIVE_TREE, {
      includeTreeDeletion: true,
    })
  ).get(target.documentId);
  if (!loaded) return null;
  const facts = loaded.base;
  if (
    facts.mount.kind !== "space" ||
    facts.owner.kind !== "project" ||
    facts.owner.projectId !== binding.targetSpaceId
  )
    return null;
  return {
    base: { ...facts, mount, mountNodeId: binding.nodeId },
    survivingDraft: loaded.survivingDraft,
  };
}

type SourceRow = {
  sourceId: TreeListId;
  rootThreadId: ThreadId | null;
  thread: FileThreadOwner | null;
  scheme: string;
  sourceHidden: boolean;
  work: Pick<WorkRow, "id" | "handle" | "isNoWork" | "archivedAt" | "deletedAt"> | null;
  owner: TreeOwner;
  projectDeletedAt: Date | null;
};

async function sourceRows(
  db: Database,
  sourceIds: readonly TreeListId[],
): Promise<Map<TreeListId, SourceRow>> {
  if (sourceIds.length === 0) return new Map();
  const rows = await currentDrizzleDb(db)
    .select({
      sourceId: treeLists.id,
      rootThreadId: treeLists.rootThreadId,
      thread: { visibility: threads.visibility, createdByUserId: threads.createdByUserId },
      scheme: sql<string>`CASE WHEN ${treeLists.userId} IS NOT NULL THEN 'home'
        WHEN ${treeLists.projectId} IS NOT NULL THEN 'space' ELSE 'scratch' END`,
      sourceHidden: sql<boolean>`${treeLists.rootThreadId} IS NOT NULL AND NOT ${lineageHasLiveMember(treeLists.rootThreadId)}`,
      work: {
        id: works.id,
        projectId: works.projectId,
        handle: works.handle,
        isNoWork: works.isNoWork,
        archivedAt: works.archivedAt,
        deletedAt: works.deletedAt,
      },
      projectId: treeListProjectId,
      userId: treeLists.userId,
      projectDeletedAt: projects.deletedAt,
    })
    .from(treeLists)
    .leftJoin(works, eq(works.id, treeLists.workId))
    .leftJoin(threads, eq(threads.id, treeLists.rootThreadId))
    .leftJoin(projects, eq(projects.id, treeListProjectId))
    .where(inArray(treeLists.id, [...new Set(sourceIds)]));
  return new Map(
    rows.map(({ projectId, userId, ...row }) => [
      row.sourceId,
      { ...row, owner: ownerFrom({ projectId, userId }) },
    ]),
  );
}

type DocumentBaseRow = SourceRow & { inTrash: boolean };

function documentBase(
  row: DocumentBaseRow,
  documentId: DocumentId,
  folders: readonly FolderRow[],
  includeTreeDeletion = true,
): BaseFacts {
  if (!isProjectContextTreeScheme(row.scheme))
    throw new Error(`Document ${documentId} has an invalid source`);
  const mount = sourceMount(row.scheme);
  return {
    owner: row.owner,
    projectDeleted: row.projectDeletedAt !== null,
    ownerRootThreadId: row.rootThreadId,
    ...(row.thread && { ownerThread: row.thread }),
    ownerChatThreadId: null,
    ownerWork: row.work ? workFacts(row.work) : null,
    sourceHidden: row.sourceHidden,
    deleted: includeTreeDeletion && row.inTrash,
    mount: { kind: mount.kind, mode: mountMode(mount) },
    self: { kind: "document", id: documentId },
    ancestors: [
      ...folders.map((folder): FileNode => ({ kind: "folder", id: folder.id })),
      ...sourceAncestors(row.sourceId, row.work?.id ?? null, row.owner),
    ],
  };
}

async function loadDocuments(
  db: Database,
  documentIds: readonly DocumentId[],
  view: TreeView,
  options: { includeTreeDeletion: boolean },
): Promise<Map<DocumentId, { base: BaseFacts; survivingDraft: boolean }>> {
  const lineages = await createTreeReader(db).lineages(view, documentIds);
  const [sources, uploads] = await Promise.all([
    sourceRows(
      db,
      [...lineages.values()].map((lineage) => lineage.listId),
    ),
    loadChatUploadRows(db, { ids: documentIds.filter((id) => !lineages.has(id)) }),
  ]);
  const out = new Map<DocumentId, { base: BaseFacts; survivingDraft: boolean }>();
  for (const upload of uploads) {
    const owner = { kind: "project" as const, projectId: upload.projectId };
    out.set(upload.documentId, {
      base: {
        owner,
        projectDeleted: upload.projectDeletedAt !== null,
        ownerChatThreadId: upload.chatId,
        ownerThread: { visibility: upload.visibility, createdByUserId: upload.createdByUserId },
        ownerWork: null,
        ownerRootThreadId: null,
        sourceHidden: upload.hidden,
        deleted: upload.hidden || upload.contentPurgedAt !== null,
        mount: { kind: "uploads", mode: "read" },
        self: { kind: "document", id: upload.documentId },
        ancestors: [ownerNode(owner)],
      },
      survivingDraft: false,
    });
  }
  for (const [documentId, lineage] of lineages) {
    const source = sources.get(lineage.listId);
    if (!source || !isProjectContextTreeScheme(source.scheme)) continue;
    out.set(documentId, {
      base: documentBase(
        { ...source, inTrash: lineage.inTrash },
        documentId,
        lineage.folders,
        options.includeTreeDeletion,
      ),
      survivingDraft: view.kind === "draft" && lineage.inTrash && lineage.status === "visible",
    });
  }
  return out;
}

async function loadContainer(
  db: Database,
  mount: FileMount,
  owner: FileOwnerRef,
): Promise<BaseFacts | null> {
  if (owner.scope === "account") return loadAccountContainer(db, mount, owner.userId);
  const work = owner.scope === "work" ? await readWork(db, owner.workId) : null;
  if (owner.scope === "work" && !work) return null;
  let ownerLive = true;
  let ownerThread: FileThreadOwner | undefined;
  if (owner.scope === "chat") {
    if (mount.kind !== "uploads" || !isUuid(owner.threadId)) return null;
    const [chat] = await currentDrizzleDb(db)
      .select({
        visibility: threads.visibility,
        createdByUserId: threads.createdByUserId,
        deletedAt: threads.deletedAt,
      })
      .from(threads)
      .where(and(eq(threads.id, owner.threadId), eq(threads.projectId, owner.projectId)));
    if (!chat) return null;
    ownerThread = chat;
    ownerLive = !chat.deletedAt;
  }
  if (owner.scope === "lineage") {
    const [root] = await currentDrizzleDb(db)
      .select({
        visibility: threads.visibility,
        createdByUserId: threads.createdByUserId,
        live: lineageHasLiveMember(owner.rootThreadId),
      })
      .from(threads)
      .where(
        and(
          eq(threads.id, owner.rootThreadId),
          eq(threads.rootThreadId, owner.rootThreadId),
          eq(threads.projectId, owner.projectId),
        ),
      )
      .limit(1);
    if (!root || mount.kind !== "scratch") return null;
    ownerLive = root.live;
    ownerThread = { visibility: root.visibility, createdByUserId: root.createdByUserId };
  }
  const projectId = work ? work.projectId : (owner as { projectId: ProjectId }).projectId;
  const [project] = await currentDrizzleDb(db)
    .select({ deletedAt: projects.deletedAt })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) return null;
  const listId =
    owner.scope === "work" && mount.kind === "scratch"
      ? await listIdOf(db, { kind: "work-scratch", workId: owner.workId })
      : owner.scope === "lineage"
        ? await listIdOf(db, { kind: "lineage-scratch", rootThreadId: owner.rootThreadId })
        : mount.kind === "space" || mount.kind === "mount"
          ? await listIdOf(db, { kind: "project", projectId })
          : null;
  return {
    owner: { kind: "project", projectId },
    projectDeleted: project.deletedAt !== null,
    ownerRootThreadId: owner.scope === "lineage" ? owner.rootThreadId : null,
    ownerChatThreadId: owner.scope === "chat" ? owner.threadId : null,
    ...(ownerThread && { ownerThread }),
    ownerWork: work ? workFacts(work) : null,
    sourceHidden: !ownerLive,
    deleted: false,
    mount,
    self: null,
    ancestors: sourceAncestors(listId, work?.id ?? null, {
      kind: "project",
      projectId,
    }),
  };
}

async function loadAccountContainer(
  db: Database,
  mount: FileMount,
  userId: UserId,
): Promise<BaseFacts | null> {
  if (mount.kind !== "home" || !isUuid(userId)) return null;
  const listId = await listIdOf(db, { kind: "account", userId });
  if (!listId) return null;
  const owner: TreeOwner = { kind: "account", userId };
  return {
    owner,
    projectDeleted: false,
    ownerRootThreadId: null,
    ownerChatThreadId: null,
    ownerWork: null,
    deleted: false,
    mount,
    self: null,
    ancestors: sourceAncestors(listId, null, owner),
  };
}

function sourceAncestors(
  sourceId: TreeListId | null,
  workId: WorkId | null,
  owner: TreeOwner,
): FileNode[] {
  return [
    ...(sourceId ? [{ kind: "source", id: sourceId } as const] : []),
    ...(workId ? [{ kind: "work", id: workId } as const] : []),
    ownerNode(owner),
  ];
}

async function readWork(db: Database, workId: WorkId): Promise<WorkRow | null> {
  if (!isUuid(workId)) return null;
  const [row] = await currentDrizzleDb(db)
    .select({
      id: works.id,
      projectId: works.projectId,
      handle: works.handle,
      isNoWork: works.isNoWork,
      archivedAt: works.archivedAt,
      deletedAt: works.deletedAt,
    })
    .from(works)
    .where(eq(works.id, workId))
    .limit(1);
  return row ?? null;
}

function workFacts(
  row: Pick<WorkRow, "id" | "handle" | "isNoWork" | "archivedAt" | "deletedAt">,
): FileWorkFacts {
  return {
    id: row.id,
    handle: row.handle,
    isNoWork: row.isNoWork,
    archived: row.archivedAt !== null,
    deleted: row.deletedAt !== null,
  };
}

async function readDraftOwner(
  db: Database,
  draftId: DraftId,
): Promise<{ projectId: ProjectId; facts: FileDraftOwnerFacts } | null> {
  const named = draftOwnerSql();
  const [draft] = await currentDrizzleDb(db)
    .select({
      projectId: drafts.projectId,
      deletedAt: drafts.deletedAt,
      workId: named.workId,
      rootThreadId: named.rootThreadId,
    })
    .from(drafts)
    .where(eq(drafts.id, draftId))
    .limit(1);
  if (!draft) return null;
  const { projectId } = draft;
  const owner = ownerOfColumns(draft);
  if (owner?.kind === "work") {
    const work = await readWork(db, owner.workId);
    if (work)
      return {
        projectId,
        facts: {
          draftId,
          projectId,
          owner,
          ...workFacts(work),
          deleted: work.deletedAt !== null || draft.deletedAt !== null,
          purged: false,
          frozen: false,
        },
      };
  }
  if (owner?.kind === "lineage") {
    const [root] = await currentDrizzleDb(db)
      .select({
        ref: threads.ref,
        live: lineageHasLiveMember(owner.rootThreadId),
        visibility: threads.visibility,
        createdByUserId: threads.createdByUserId,
      })
      .from(threads)
      .where(eq(threads.id, owner.rootThreadId))
      .limit(1);
    if (root)
      return {
        projectId,
        facts: {
          draftId,
          projectId,
          owner,
          handle: root.ref,
          isNoWork: false,
          archived: false,
          deleted: false,
          purged: false,
          frozen: !root.live,
          thread: { visibility: root.visibility, createdByUserId: root.createdByUserId },
        },
      };
  }
  return {
    projectId,
    facts: {
      draftId,
      projectId,
      owner: null,
      handle: null,
      isNoWork: false,
      archived: false,
      deleted: false,
      purged: false,
      frozen: false,
    },
  };
}

function missingOwner(draftId: DraftId): FileDraftOwnerFacts {
  return {
    draftId,
    owner: null,
    handle: null,
    isNoWork: false,
    archived: false,
    deleted: true,
    purged: true,
    frozen: false,
  };
}
