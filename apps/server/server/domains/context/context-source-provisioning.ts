import type { ProjectId, ThreadId, UserId } from "@meridian/contracts";
import { contextRootUri } from "@meridian/contracts/context-uri";
import type { Database } from "@meridian/database";
import { contextSources, works } from "@meridian/database/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  getDrizzleTransactionLocal,
  runAfterDrizzleCommit,
  runInDrizzleTransaction,
  setDrizzleTransactionLocal,
} from "../../shared/drizzle-transaction.js";
import { requireLockedActiveWorks } from "../../shared/work-lifecycle-lock.js";
import { projectWriteKeys } from "../../shared/write-key-owners.js";
import { type WriteKeys, writeKeysEnabled } from "../../shared/write-keys.js";
import {
  DrizzleContextDocumentStore,
  locateDocumentById,
} from "./adapters/context-fs/drizzle-store.js";
import { createDrizzleLineageScratchLifecycle } from "./adapters/lineage-scratch-lifecycle.js";
import type { ContextDocumentStore } from "./ports/context-document-store.js";
import type { ProjectContextFsScheme, WorkScopedContextFsScheme } from "./ports/context-port.js";
import type { ProjectHintPort } from "./ports/project-hints.js";
import type { TreeView } from "./tree/tree-view.js";

export async function findNoWorkId(db: Database, projectId: string): Promise<string | null> {
  const [row] = await currentDrizzleDb(db)
    .select({ id: works.id })
    .from(works)
    .where(and(eq(works.projectId, projectId), eq(works.isNoWork, true), isNull(works.deletedAt)))
    .limit(1);
  return row?.id ?? null;
}

type SourceHints = Pick<ProjectHintPort, "publishSourcesHint">;

const PROJECT_SOURCE_SCHEMES = ["manuscript", "kb", "unfiled", "agents"] as const;

export async function provisionProjectSources(db: Database, projectId: string): Promise<string> {
  await currentDrizzleDb(db)
    .insert(contextSources)
    .values(
      PROJECT_SOURCE_SCHEMES.map((scheme) => ({
        projectId,
        slug: scheme,
        scope: "project" as const,
      })),
    );
  const manuscript = await findProjectContextSource(db, projectId, "manuscript", "");
  if (!manuscript) throw new Error(`Failed to provision sources for project ${projectId}`);
  return manuscript;
}

export async function provisionWorkScratch(db: Database, workId: string): Promise<void> {
  await currentDrizzleDb(db).insert(contextSources).values({
    workId,
    slug: "scratch",
    scope: "work",
  });
}

function required(find: () => Promise<string | null>, what: string): () => Promise<string> {
  return async () => {
    const id = await find();
    if (!id) throw new Error(`The ${what} context source does not exist`);
    return id;
  };
}

async function findProjectContextSource(
  db: Database,
  projectId: string,
  scheme: ProjectContextFsScheme,
  userId: string,
): Promise<string | null> {
  const [row] = await currentDrizzleDb(db)
    .select({ id: contextSources.id })
    .from(contextSources)
    .where(
      and(
        scheme === "user"
          ? and(eq(contextSources.scope, "account"), eq(contextSources.userId, userId as UserId))
          : and(
              eq(contextSources.projectId, projectId as ProjectId),
              isNull(contextSources.workId),
              isNull(contextSources.rootThreadId),
            ),
        eq(contextSources.slug, scheme),
        isNull(contextSources.deletedAt),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

async function findWorkContextSource(
  db: Database,
  workId: string,
  scheme: WorkScopedContextFsScheme,
): Promise<string | null> {
  const [row] = await currentDrizzleDb(db)
    .select({ id: contextSources.id })
    .from(contextSources)
    .where(
      and(
        eq(contextSources.workId, workId),
        eq(contextSources.slug, scheme),
        isNull(contextSources.deletedAt),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

class SourceResolvedContextDocumentStore implements ContextDocumentStore {
  private sourceId: Promise<string> | null = null;
  private readonly transactionSourceIdKey = {};
  private readonly transactionExistingSourceIdKey = {};

  constructor(
    private readonly db: Database,
    private readonly ensureSourceId: () => Promise<string>,
    private readonly findSourceId: () => Promise<string | null>,
    private readonly writeKeys: WriteKeys | (() => Promise<WriteKeys>),
    private readonly workId?: string | (() => Promise<string>),
    private readonly beforeWrite?: () => Promise<void>,
  ) {}

  private async resolvedWorkId(): Promise<string | undefined> {
    return typeof this.workId === "function" ? this.workId() : this.workId;
  }

  private async keysForWrite() {
    return typeof this.writeKeys === "function" ? this.writeKeys() : this.writeKeys;
  }

  private async sourceStore(): Promise<DrizzleContextDocumentStore> {
    const writeKeys = writeKeysEnabled ? await this.keysForWrite() : undefined;
    const sourceId = await runInDrizzleTransaction(
      this.db,
      { label: "context.ensure_source", writeKeys },
      async () => {
        if (this.sourceId) return this.sourceId;
        let pending = getDrizzleTransactionLocal<Promise<string>>(this.transactionSourceIdKey);
        if (!pending) {
          pending = (async () => {
            return this.ensureSourceId();
          })();
          setDrizzleTransactionLocal(this.transactionSourceIdKey, pending);
          runAfterDrizzleCommit(() => {
            this.sourceId ??= pending ?? null;
          });
        }
        return pending;
      },
    );
    return this.storeForSource(sourceId);
  }

  private storeForSource(sourceId: string): DrizzleContextDocumentStore {
    return new DrizzleContextDocumentStore({
      db: this.db,
      contextSourceId: sourceId,
    });
  }

  private async readableSourceStore(): Promise<DrizzleContextDocumentStore | null> {
    const existing = await this.existingContextSourceId();
    return existing ? this.storeForSource(existing) : null;
  }

  async resolveDocumentAt(view: TreeView, path: string) {
    return (
      (await this.readableSourceStore())?.resolveDocumentAt(view, path) ?? {
        kind: "not_found" as const,
      }
    );
  }

  async resolveFolderAt(view: TreeView, path: string) {
    const store = await this.readableSourceStore();
    if (store) return store.resolveFolderAt(view, path);
    return path.split("/").every((segment) => segment === "")
      ? { kind: "found" as const, node: null }
      : { kind: "not_found" as const };
  }

  findDocumentById(view: TreeView, documentId: string) {
    return locateDocumentById(this.db, view, documentId);
  }

  async readSubtree(id: string) {
    return (await this.readableSourceStore())?.readSubtree(id) ?? null;
  }

  async listTree(view: TreeView) {
    return (await this.readableSourceStore())?.listTree(view) ?? { folders: [], documents: [] };
  }

  async contextSourceId() {
    return (await this.sourceStore()).contextSourceId();
  }

  async existingContextSourceId(): Promise<string | null> {
    if (this.sourceId) return this.sourceId;
    return runInDrizzleTransaction(this.db, async () => {
      const pendingProvision = getDrizzleTransactionLocal<Promise<string>>(
        this.transactionSourceIdKey,
      );
      if (pendingProvision) return pendingProvision;
      let pending = getDrizzleTransactionLocal<Promise<string | null>>(
        this.transactionExistingSourceIdKey,
      );
      if (!pending) {
        pending = this.findSourceId();
        setDrizzleTransactionLocal(this.transactionExistingSourceIdKey, pending);
        runAfterDrizzleCommit(async () => {
          const sourceId = await pending;
          if (sourceId) this.sourceId ??= Promise.resolve(sourceId);
        });
      }
      return pending;
    });
  }

  async transaction<T>(operation: () => Promise<T>) {
    const writeKeys = writeKeysEnabled ? await this.keysForWrite() : undefined;
    return runInDrizzleTransaction(this.db, { label: "context.write", writeKeys }, async () => {
      const workId = await this.resolvedWorkId();
      if (workId) await requireLockedActiveWorks(this.db, [workId]);
      await this.beforeWrite?.();
      await this.sourceStore();
      return operation();
    });
  }

  async listFolders(view: TreeView, parentId: string | null) {
    return (await this.readableSourceStore())?.listFolders(view, parentId) ?? [];
  }

  async listDocuments(view: TreeView, folderId: string | null) {
    return (await this.readableSourceStore())?.listDocuments(view, folderId) ?? [];
  }
}

export function createProjectContextDocumentStore(
  db: Database,
  projectId: string,
  scheme: ProjectContextFsScheme,
  userId: string,
): ContextDocumentStore {
  const find = () => findProjectContextSource(db, projectId, scheme, userId);
  return new SourceResolvedContextDocumentStore(
    db,
    required(find, contextRootUri(scheme)),
    find,
    scheme === "user" ? { accounts: [userId] } : { projects: [projectId] },
  );
}

export function createWorkContextDocumentStore(
  db: Database,
  workId: string,
  scheme: WorkScopedContextFsScheme,
): ContextDocumentStore {
  const find = () => findWorkContextSource(db, workId, scheme);
  return new SourceResolvedContextDocumentStore(
    db,
    required(find, contextRootUri(scheme)),
    find,
    () => projectWriteKeys(db, "work", workId),
    workId,
  );
}

export function createLineageContextDocumentStore(
  db: Database,
  projectId: string,
  rootThreadId: string,
  hints: SourceHints,
): ContextDocumentStore {
  const lifecycle = createDrizzleLineageScratchLifecycle(db, undefined, undefined, hints);
  const find = async () => {
    const [row] = await currentDrizzleDb(db)
      .select({ id: contextSources.id })
      .from(contextSources)
      .where(
        and(
          eq(contextSources.projectId, projectId),
          eq(contextSources.rootThreadId, rootThreadId),
          eq(contextSources.slug, "scratch"),
          isNull(contextSources.deletedAt),
        ),
      )
      .limit(1);
    return row?.id ?? null;
  };
  return new SourceResolvedContextDocumentStore(
    db,
    () => lifecycle.ensureSource(projectId, rootThreadId),
    find,
    { projects: [projectId] },
    undefined,
    () => lifecycle.requireLive(projectId, rootThreadId),
  );
}

async function findChatContextSource(
  db: Database,
  projectId: string,
  chatId: string,
  scheme: "uploads",
): Promise<string | null> {
  const [row] = await currentDrizzleDb(db)
    .select({ id: contextSources.id })
    .from(contextSources)
    .where(
      and(
        eq(contextSources.projectId, projectId),
        eq(contextSources.chatThreadId, chatId),
        eq(contextSources.slug, scheme),
        isNull(contextSources.deletedAt),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

async function ensureChatContextSource(
  db: Database,
  projectId: string,
  chatId: string,
  scheme: "uploads",
  hints: SourceHints,
): Promise<string> {
  const existing = await findChatContextSource(db, projectId, chatId, scheme);
  if (existing) return existing;
  const [created] = await currentDrizzleDb(db)
    .insert(contextSources)
    .values({
      projectId: projectId as ProjectId,
      chatThreadId: chatId as ThreadId,
      slug: scheme,
      scope: "chat",
    })
    .onConflictDoNothing({
      target: [contextSources.chatThreadId, contextSources.slug],
      where: sql`${contextSources.chatThreadId} IS NOT NULL`,
    })
    .returning({ id: contextSources.id });
  if (created) {
    hints.publishSourcesHint(projectId);
    return created.id;
  }
  const raced = await findChatContextSource(db, projectId, chatId, scheme);
  if (!raced) throw new Error(`Failed to provision ${scheme} context source for chat ${chatId}`);
  return raced;
}

export function createChatContextDocumentStore(
  db: Database,
  projectId: string,
  chatId: string,
  scheme: "uploads",
  hints: SourceHints,
): ContextDocumentStore {
  return new SourceResolvedContextDocumentStore(
    db,
    () => ensureChatContextSource(db, projectId, chatId, scheme, hints),
    () => findChatContextSource(db, projectId, chatId, scheme),
    { projects: [projectId] },
  );
}
