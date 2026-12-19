import type { DocumentId, TreeListId } from "@meridian/contracts";
import type { Database } from "@meridian/database";
import { works } from "@meridian/database/schema";
import { and, eq, isNull } from "drizzle-orm";
import {
  currentDrizzleDb,
  getDrizzleTransactionLocal,
  runAfterDrizzleCommit,
  runInDrizzleTransaction,
  setDrizzleTransactionLocal,
} from "../../shared/drizzle-transaction.js";
import { confirmScopedEdits } from "../../shared/edit-confirmation.js";
import type { WriteKeys } from "../../shared/write-keys.js";
import {
  type ChapterLinkReaderDeps,
  createChapterLinks,
  ensureListId,
  listIdOf,
  type TreeList,
  type TreeView,
  writeKeysForLists,
} from "../tree/index.js";
import {
  DrizzleContextDocumentStore,
  locateDocumentById,
  locateDocumentsByIds,
} from "./adapters/context-fs/drizzle-store.js";
import type { ContextDocumentStore } from "./ports/context-document-store.js";

export async function findNoWorkId(db: Database, projectId: string): Promise<string | null> {
  const [row] = await currentDrizzleDb(db)
    .select({ id: works.id })
    .from(works)
    .where(and(eq(works.projectId, projectId), eq(works.isNoWork, true), isNull(works.deletedAt)))
    .limit(1);
  return row?.id ?? null;
}

class ListContextDocumentStore implements ContextDocumentStore {
  private cachedListId: Promise<string> | null = null;
  private readonly transactionListIdKey = {};
  private readonly transactionExistingListIdKey = {};

  constructor(
    private readonly db: Database,
    private readonly ensureListId: () => Promise<string>,
    private readonly findListId: () => Promise<string | null>,
    private readonly writeKeys: WriteKeys,
    private readonly visiblePath?: (path: string) => boolean,
    private readonly projectId?: string,
  ) {}

  private async listStore(): Promise<DrizzleContextDocumentStore> {
    if (this.cachedListId) return this.storeForList(await this.cachedListId);
    const listId = await runInDrizzleTransaction(
      this.db,
      { label: "context.ensure_list", writeKeys: this.writeKeys },
      async () => {
        if (this.cachedListId) return this.cachedListId;
        let pending = getDrizzleTransactionLocal<Promise<string>>(this.transactionListIdKey);
        if (!pending) {
          pending = (async () => {
            return this.ensureListId();
          })();
          setDrizzleTransactionLocal(this.transactionListIdKey, pending);
          runAfterDrizzleCommit(() => {
            this.cachedListId ??= pending ?? null;
          });
        }
        return pending;
      },
    );
    return this.storeForList(listId);
  }

  private storeForList(listId: string): DrizzleContextDocumentStore {
    return new DrizzleContextDocumentStore({
      db: this.db,
      listId: listId,
      writeKeys: this.writeKeys,
      visiblePath: this.visiblePath,
    });
  }

  private async readableListStore(): Promise<DrizzleContextDocumentStore | null> {
    const existing = await this.existingTreeListId();
    return existing ? this.storeForList(existing) : null;
  }

  async resolveDocumentAt(view: TreeView, path: string, options?: { exact?: boolean }) {
    return (
      (await this.readableListStore())?.resolveDocumentAt(view, path, options) ?? {
        kind: "not_found" as const,
      }
    );
  }

  async resolveFolderAt(view: TreeView, path: string) {
    const store = await this.readableListStore();
    if (store) return store.resolveFolderAt(view, path);
    return path.split("/").every((segment) => segment === "")
      ? { kind: "found" as const, node: null }
      : { kind: "not_found" as const };
  }

  async findDocumentById(view: TreeView, documentId: string) {
    const found = await locateDocumentById(this.db, view, documentId);
    return found && (this.visiblePath?.(found.path) ?? true) ? found : null;
  }

  async readSubtree(id: string) {
    return (await this.readableListStore())?.readSubtree(id) ?? null;
  }

  async ownedComments(view: TreeView, owners: readonly string[], reader: ChapterLinkReaderDeps) {
    if (!this.projectId || !owners.length) return [];
    const listId = await this.existingTreeListId();
    if (!listId) return [];
    const chapters = createChapterLinks(this.db, reader, "comment");
    const ownership = await chapters.ownedBy(view, listId as TreeListId, owners as DocumentId[]);
    if (!ownership.size) return [];
    const found = await locateDocumentsByIds(this.db, view, [...ownership.keys()]);
    const result: Array<
      NonNullable<Awaited<ReturnType<typeof locateDocumentById>>> & { ownerId: DocumentId }
    > = [];
    for (const [id, ownerId] of ownership) {
      const entry = found.get(id);
      if (entry && (this.visiblePath?.(entry.path) ?? true)) {
        result.push({ ...entry, ownerId });
      }
    }
    return result;
  }

  async listTree(view: TreeView) {
    return (await this.readableListStore())?.listTree(view) ?? { folders: [], documents: [] };
  }

  async listId() {
    return (await this.listStore()).listId();
  }

  async existingTreeListId(): Promise<string | null> {
    if (this.cachedListId) return this.cachedListId;
    return runInDrizzleTransaction(this.db, async () => {
      const pendingProvision = getDrizzleTransactionLocal<Promise<string>>(
        this.transactionListIdKey,
      );
      if (pendingProvision) return pendingProvision;
      let pending = getDrizzleTransactionLocal<Promise<string | null>>(
        this.transactionExistingListIdKey,
      );
      if (!pending) {
        pending = this.findListId();
        setDrizzleTransactionLocal(this.transactionExistingListIdKey, pending);
        runAfterDrizzleCommit(async () => {
          const listId = await pending;
          if (listId) this.cachedListId ??= Promise.resolve(listId);
        });
      }
      return pending;
    });
  }

  async transaction<T>(operation: () => Promise<T>) {
    return runInDrizzleTransaction(
      this.db,
      { label: "context.write", writeKeys: this.writeKeys },
      async () => {
        await confirmScopedEdits();
        await this.listStore();
        return operation();
      },
    );
  }

  async listFolders(view: TreeView, parentId: string | null) {
    return (await this.readableListStore())?.listFolders(view, parentId) ?? [];
  }

  async listDocuments(view: TreeView, folderId: string | null) {
    return (await this.readableListStore())?.listDocuments(view, folderId) ?? [];
  }
}

export function createContextDocumentStore(
  db: Database,
  list: TreeList,
  visiblePath?: (path: string) => boolean,
): ContextDocumentStore {
  const find = () => listIdOf(db, list);
  return new ListContextDocumentStore(
    db,
    async () => {
      const id = await ensureListId(db, list);
      if (!id) throw new Error("Context tree list is missing");
      return id;
    },
    find,
    writeKeysForLists([list]),
    visiblePath,
    list.kind === "project" ? list.projectId : undefined,
  );
}

export function createProjectContextDocumentStore(
  db: Database,
  projectId: string,
  scheme: "space" | "home",
  userId: string,
): ContextDocumentStore {
  return createContextDocumentStore(
    db,
    scheme === "home" ? { kind: "account", userId } : { kind: "project", projectId },
  );
}
