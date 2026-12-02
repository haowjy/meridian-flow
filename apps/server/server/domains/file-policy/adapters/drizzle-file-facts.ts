import type { DraftId } from "@meridian/contracts";
import { mountMode } from "@meridian/contracts/address";
import { isProjectContextTreeScheme, sourceMount } from "@meridian/contracts/protocol";
import type {
  ContextSourceId,
  DocumentId,
  FolderId,
  ProjectId,
  ThreadId,
  UserId,
  WorkId,
} from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { contextSources, drafts, projects, threads, works } from "@meridian/database/schema";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  draftOwnerSql,
  lineageHasLiveMember,
  ownerOfColumns,
} from "../../../shared/draft-owner.js";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { isUuid } from "../../../shared/uuid.js";
import type { TreeOwner } from "../../tree/index.js";
import {
  createTreeReader,
  loadChatUploadRows,
  ownerFrom,
  sourceOwnerProjectId,
  type TreeView,
} from "../../tree/index.js";
import {
  type FileDraftOwnerFacts,
  type FileFacts,
  type FileMount,
  type FileNode,
  type FileOwnerRef,
  type FileWorkFacts,
  ownerNode,
} from "../domain/types.js";
import type { FileFactsPort, FileFactsRequest } from "../ports/file-facts.js";

type WorkRow = {
  id: WorkId;
  projectId: ProjectId;
  accountId: UserId;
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
    if (target.kind === "container") {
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
    if (
      draftOwner &&
      (facts.owner.kind !== "project" || facts.owner.projectId !== draftOwner.projectId)
    )
      return null;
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
      const draftOwner =
        draftOwnerId === undefined ? undefined : await readDraftOwner(db, draftOwnerId);
      for (const { view, ids } of groups.values()) {
        for (const [documentId, { base, survivingDraft }] of await loadDocuments(db, ids, view, {
          includeTreeDeletion: true,
        })) {
          const target = { kind: "document", documentId } as const;
          const facts: FileFacts = { ...base, target };
          if (draftOwnerId === undefined || facts.mount.mode !== "draftable") {
            out.set(documentId, facts);
            continue;
          }
          if (
            draftOwner &&
            (facts.owner.kind !== "project" || facts.owner.projectId !== draftOwner.projectId)
          )
            continue;
          out.set(documentId, {
            ...facts,
            draftOwner: draftOwner?.facts ?? missingOwner(draftOwnerId),
            ...(draftOwner && facts.deleted && survivingDraft ? { survivingDraft: true } : {}),
          });
        }
      }
      return out;
    },
  };
}

type BaseFacts = Omit<FileFacts, "target" | "draftOwner">;

type SourceRow = {
  sourceId: ContextSourceId;
  rootThreadId: ThreadId | null;
  scheme: string;
  sourceDeletedAt: Date | null;
  work: Pick<WorkRow, "id" | "handle" | "isNoWork" | "archivedAt" | "deletedAt"> | null;
  owner: TreeOwner;
  ownerAccountId: UserId;
  projectDeletedAt: Date | null;
};

async function sourceRows(
  db: Database,
  sourceIds: readonly ContextSourceId[],
): Promise<Map<ContextSourceId, SourceRow>> {
  if (sourceIds.length === 0) return new Map();
  const rows = await currentDrizzleDb(db)
    .select({
      sourceId: contextSources.id,
      rootThreadId: contextSources.rootThreadId,
      scheme: contextSources.slug,
      sourceDeletedAt: contextSources.deletedAt,
      work: {
        id: works.id,
        projectId: works.projectId,
        handle: works.handle,
        isNoWork: works.isNoWork,
        archivedAt: works.archivedAt,
        deletedAt: works.deletedAt,
      },
      projectId: sourceOwnerProjectId,
      userId: contextSources.userId,
      ownerAccountId: sql<UserId>`coalesce(${contextSources.userId}, ${projects.userId})`,
      projectDeletedAt: projects.deletedAt,
    })
    .from(contextSources)
    .leftJoin(works, eq(works.id, contextSources.workId))
    .leftJoin(projects, eq(projects.id, sourceOwnerProjectId))
    .where(inArray(contextSources.id, [...new Set(sourceIds)]));
  return new Map(
    rows
      .filter((row) => row.ownerAccountId !== null)
      .map(({ projectId, userId, ...row }) => [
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
    ownerAccountId: row.ownerAccountId as UserId,
    projectDeleted: row.projectDeletedAt !== null,
    ownerRootThreadId: row.rootThreadId,
    ownerChatThreadId: null,
    ownerWork: row.work ? workFacts(row.work) : null,
    sourceHidden: row.sourceDeletedAt !== null,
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
      [...lineages.values()].map((lineage) => lineage.contextSourceId),
    ),
    loadChatUploadRows(db, { ids: documentIds.filter((id) => !lineages.has(id)) }),
  ]);
  const out = new Map<DocumentId, { base: BaseFacts; survivingDraft: boolean }>();
  for (const upload of uploads) {
    const owner = { kind: "project" as const, projectId: upload.projectId };
    out.set(upload.documentId, {
      base: {
        owner,
        ownerAccountId: upload.accountId,
        projectDeleted: upload.projectDeletedAt !== null,
        ownerChatThreadId: upload.chatId,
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
    const source = sources.get(lineage.contextSourceId);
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
  if (owner.scope === "chat" && mount.kind !== "uploads") return null;
  if (owner.scope === "lineage") {
    const [root] = await currentDrizzleDb(db)
      .select({ id: threads.id, live: lineageHasLiveMember(owner.rootThreadId) })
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
  }
  const projectId = work ? work.projectId : (owner as { projectId: ProjectId }).projectId;
  const [project] = await currentDrizzleDb(db)
    .select({ ownerAccountId: projects.userId, deletedAt: projects.deletedAt })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) return null;
  const [source] =
    mount.kind === "space" || mount.kind === "uploads"
      ? []
      : await currentDrizzleDb(db)
          .select({ id: contextSources.id })
          .from(contextSources)
          .where(
            and(
              eq(contextSources.slug, mount.kind),
              work
                ? eq(contextSources.workId, work.id)
                : and(
                    eq(contextSources.projectId, projectId),
                    owner.scope === "lineage"
                      ? eq(contextSources.rootThreadId, owner.rootThreadId)
                      : isNull(contextSources.rootThreadId),
                  ),
              isNull(contextSources.deletedAt),
            ),
          )
          .limit(1);
  return {
    owner: { kind: "project", projectId },
    ownerAccountId: project.ownerAccountId as UserId,
    projectDeleted: project.deletedAt !== null,
    ownerRootThreadId: owner.scope === "lineage" ? owner.rootThreadId : null,
    ownerChatThreadId: owner.scope === "chat" ? owner.threadId : null,
    ownerWork: work ? workFacts(work) : null,
    sourceHidden: !ownerLive,
    deleted: false,
    mount,
    self: null,
    ancestors: sourceAncestors(source?.id ?? null, work?.id ?? null, {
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
  const [source] = await currentDrizzleDb(db)
    .select({ id: contextSources.id })
    .from(contextSources)
    .where(
      and(
        eq(contextSources.scope, "account"),
        eq(contextSources.userId, userId),
        isNull(contextSources.deletedAt),
      ),
    )
    .limit(1);
  if (!source) return null;
  const owner: TreeOwner = { kind: "account", userId };
  return {
    owner,
    ownerAccountId: userId,
    projectDeleted: false,
    ownerRootThreadId: null,
    ownerChatThreadId: null,
    ownerWork: null,
    deleted: false,
    mount,
    self: null,
    ancestors: sourceAncestors(source.id, null, owner),
  };
}

function sourceAncestors(
  sourceId: ContextSourceId | null,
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
      accountId: projects.userId,
      handle: works.handle,
      isNoWork: works.isNoWork,
      archivedAt: works.archivedAt,
      deletedAt: works.deletedAt,
    })
    .from(works)
    .innerJoin(projects, eq(projects.id, works.projectId))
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
        facts: { draftId, owner, ...workFacts(work), purged: false, frozen: false },
      };
  }
  if (owner?.kind === "lineage") {
    const [root] = await currentDrizzleDb(db)
      .select({ ref: threads.ref, live: lineageHasLiveMember(owner.rootThreadId) })
      .from(threads)
      .where(eq(threads.id, owner.rootThreadId))
      .limit(1);
    if (root)
      return {
        projectId,
        facts: {
          draftId,
          owner,
          handle: root.ref,
          isNoWork: false,
          archived: false,
          deleted: false,
          purged: false,
          frozen: !root.live,
        },
      };
  }
  return {
    projectId,
    facts: {
      draftId,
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
