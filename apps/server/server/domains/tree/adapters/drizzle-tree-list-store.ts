import type { DraftId } from "@meridian/contracts";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { documentSnapshots, drafts, type StoredFrontiers } from "@meridian/database/schema";
import {
  type DocVersion,
  decodeDocVersion,
  docCovers,
  docVersion,
  encodeDocVersion,
  freshServerPeerId,
  withVector,
} from "@meridian/document-model";
import {
  admit,
  listOf,
  readRecords,
  replay,
  type TreeProjection,
  type TreeRecord,
  TreeWriter,
} from "@meridian/project-tree";
import { and, eq, inArray, sql } from "drizzle-orm";
import { LoroDoc } from "loro-crdt";
import { holdsFrontiers, writeSnapshots } from "../../../shared/document-snapshots.js";
import {
  currentDrizzleDb,
  currentWriteKeys,
  type DrizzleDb,
  type DrizzleTransactionParticipant,
  deferUntilDrizzleRollback,
  enlistDrizzleTransactionParticipant,
  isInDrizzleTransaction,
  runAfterDrizzleCommit,
  runInDrizzleTransaction,
} from "../../../shared/drizzle-transaction.js";
import { confirmScopedEdits } from "../../../shared/edit-confirmation.js";
import { testHook } from "../../../shared/test-hooks.js";
import { namesOfWriteKeys } from "../../../shared/write-keys.js";
import type { FileAccessChanges } from "../../file-policy/index.js";
import type { ChapterLinkReaderDeps } from "../chapter-links.js";
import type { LinkAheadRegistry } from "../ports/link-ahead-registry.js";
import type {
  CommittedTreeUpdate,
  ListWriter,
  TreeList,
  TreeListStore,
} from "../ports/tree-list-store.js";
import { writeKeysForLists } from "../ports/tree-list-store.js";
import { attachOwnedComments } from "./comment-cascade.js";
import { ensureListId, listAccess, listIdOf, readConnection } from "./tree-list-facts.js";
import { claimNodeIds, NodeIdRefusedError, syncRows } from "./tree-list-rows.js";

type Copy = { doc: LoroDoc; writer: TreeWriter; pending: object | null; retired: boolean };

type Ownership = { token: object };

const ownership: DrizzleTransactionParticipant<Ownership> = {
  key: {},
  create: () => ({ token: {} }),
  fork: (parent) => parent,
  merge: (parent) => parent,
};

type Held = { list: TreeList; listId: string; copy: Copy };

const roomKeyOf = (listId: string) => `tree:${listId}`;
const LIST_DOC = "s";

const CHANNEL = "tree_list_advanced";

const isCreate = (record: TreeRecord): record is Extract<TreeRecord, { type: "create" }> =>
  record.type === "create";

function inOneTransaction<T>(
  lists: readonly ListWriter[],
  at: number,
  make: (lists: readonly ListWriter[]) => T,
): T {
  const each = lists[at];
  if (!each) return make(lists);
  let result: T | undefined;
  each.writer.transact(() => {
    result = inOneTransaction(lists, at + 1, make);
  });
  return result as T;
}

const unchanged = (doc: LoroDoc, before: DocVersion) => docCovers(before, docVersion(doc));

function copyOf(snapshot: Uint8Array | null): Copy {
  const doc = new LoroDoc();
  doc.setPeerId(freshServerPeerId());
  if (snapshot) doc.import(snapshot);
  return { doc, writer: new TreeWriter(doc, "server"), pending: null, retired: false };
}

export type PgTreeListStore = TreeListStore & {
  listen(): Promise<{ unlisten: () => Promise<void> }>;
};

export function createDrizzleTreeListStore(deps: {
  db: Database;
  commentReader?: ChapterLinkReaderDeps;
  onPackageTrash?: (
    list: TreeList,
    writer: TreeWriter,
    records: readonly TreeRecord[],
    before: () => TreeProjection,
    options: { cascade: boolean },
  ) => Promise<void>;
  arrivals: Pick<LinkAheadRegistry, "settleArrivals" | "settleDraftChanges">;
  recountAtCommit?: (projectId: string, set: { drafts: readonly DraftId[] }) => void;
  liveChangedUnder?: (draftIds: readonly string[]) => void;
  onDocumentLocationsChanged?: (documentIds: readonly DocumentId[]) => void;
  fileAccessChanges?: Pick<FileAccessChanges, "publish">;
}): PgTreeListStore {
  const { db } = deps;
  const copies = new Map<string, Copy>();
  const holders = new Map<Copy, number>();
  const listeners = new Set<(committed: CommittedTreeUpdate) => void>();
  const advancedListeners = new Set<(listId: string) => void>();

  const hold = (copy: Copy) => holders.set(copy, (holders.get(copy) ?? 0) + 1);
  const release = (copy: Copy) => {
    const left = (holders.get(copy) ?? 1) - 1;
    if (left > 0) holders.set(copy, left);
    else holders.delete(copy);
    if (left <= 0 && copy.retired) copy.doc.free();
  };
  const retire = (listId: string, copy: Copy) => {
    if (copies.get(listId) === copy) copies.delete(listId);
    copy.retired = true;
  };

  async function storedRow(tx: DrizzleDb, listId: string, snapshot: boolean) {
    const [row] = await tx
      .select({
        frontiers: documentSnapshots.frontiers,
        ...(snapshot ? { snapshot: documentSnapshots.snapshot } : {}),
      })
      .from(documentSnapshots)
      .where(
        and(
          eq(documentSnapshots.roomKey, roomKeyOf(listId)),
          eq(documentSnapshots.docKey, LIST_DOC),
        ),
      );
    return row as { frontiers: StoredFrontiers; snapshot?: Uint8Array } | undefined;
  }

  async function storedSnapshot(tx: DrizzleDb, listId: string): Promise<Uint8Array | null> {
    return (await storedRow(tx, listId, true))?.snapshot ?? null;
  }

  async function copyAtHead(tx: DrizzleDb, listId: string, owner: object): Promise<Copy> {
    let copy = copies.get(listId);
    if (copy && copy.pending !== null && copy.pending !== owner) {
      retire(listId, copy);
      copy = undefined;
    }
    if (copy) {
      const row = await storedRow(tx, listId, false);
      if (row && !holdsFrontiers(copy.doc, row.frontiers)) {
        const snapshot = await storedSnapshot(tx, listId);
        if (snapshot) copy.doc.import(snapshot);
      }
      return copy;
    }
    copy = copyOf(await storedSnapshot(tx, listId));
    copies.set(listId, copy);
    return copy;
  }

  async function viewCopy(tx: DrizzleDb, list: TreeList, listId: string): Promise<Copy> {
    const keys = currentWriteKeys();
    if (keys?.size && !namesOfWriteKeys(writeKeysForLists([list])).every((key) => keys.has(key))) {
      const copy = copyOf(await storedSnapshot(tx, listId));
      copy.retired = true;
      return copy;
    }
    const shared = copies.get(listId);
    const owner = isInDrizzleTransaction()
      ? enlistDrizzleTransactionParticipant(ownership).token
      : null;
    if (shared && (shared.pending === null || shared.pending === owner))
      return copyAtHead(tx, listId, owner ?? {});
    const copy = copyOf(await storedSnapshot(tx, listId));
    copy.retired = true;
    return copy;
  }

  function withLists<T>(
    lists: readonly TreeList[],
    body: (tx: DrizzleDb, held: readonly Held[], owner: object) => Promise<T>,
  ): Promise<T> {
    return runInDrizzleTransaction(
      db,
      {
        label: "tree_list.write",
        writeKeys: writeKeysForLists(lists),
        retryMissingWriteKeys: true,
      },
      async () => {
        const tx = currentDrizzleDb(db);
        const owner = enlistDrizzleTransactionParticipant(ownership).token;
        await confirmScopedEdits();
        const held: Held[] = [];
        for (const list of lists) {
          const listId = await ensureListId(tx, list);
          if (listId === null) throw new Error("The list's project or account is gone");
          const copy = await copyAtHead(tx, listId, owner);
          hold(copy);
          runAfterDrizzleCommit(() => release(copy));
          deferUntilDrizzleRollback(() => {
            retire(listId, copy);
            release(copy);
          });
          held.push({ list, listId, copy });
        }
        const drop = () => {
          for (const { listId, copy } of held) retire(listId, copy);
        };
        try {
          await testHook("treeList.afterLock");
          return await body(tx, held, owner);
        } catch (cause) {
          drop();
          throw cause;
        }
      },
    );
  }

  async function commitChange(
    tx: DrizzleDb,
    list: TreeList,
    copy: Copy,
    listId: string,
    before: DocVersion,
    created: readonly TreeRecord[],
    claimed: readonly TreeRecord[],
    records: readonly TreeRecord[],
    earlierCount: number,
    reconcilePackageFiles = false,
  ): Promise<CommittedTreeUpdate> {
    const [refused] = await claimNodeIds(tx, listId, claimed);
    if (refused !== undefined) throw new NodeIdRefusedError(refused);
    await deps.onPackageTrash?.(
      list,
      copy.writer,
      records,
      () => replay(listOf(copy.doc).records().slice(0, earlierCount)),
      { cascade: !reconcilePackageFiles },
    );
    if (list.kind === "project" && deps.commentReader)
      await attachOwnedComments(db, copy.writer, listId, deps.commentReader, records);
    const update = withVector(before, (from) => copy.doc.export({ mode: "update", from }));
    await writeSnapshots(tx, [{ roomKey: roomKeyOf(listId), docKey: LIST_DOC, doc: copy.doc }]);
    // Delivered at the commit, to every instance: a room on another process catches up from it.
    await tx.execute(sql`select pg_notify(${CHANNEL}, ${listId})`);
    await testHook("treeList.afterAppend");
    const {
      changedDrafts,
      draftLinkChanges,
      liveChangedUnder,
      reassigned,
      arrivals,
      movedDocuments,
    } = await syncRows(tx, list, listId, copy.doc, created);
    if (changedDrafts.length > 0) {
      const owners = await tx
        .select({
          id: drafts.id,
          projectId: drafts.projectId,
        })
        .from(drafts)
        .where(inArray(drafts.id, changedDrafts));
      const toRecount: DraftId[] = [];
      const toWake: DraftId[] = [];
      for (const { id, projectId } of owners)
        if (list.kind === "project" && projectId === list.projectId) toRecount.push(id);
        else toWake.push(id);
      if (toRecount.length > 0 && list.kind === "project")
        deps.recountAtCommit?.(list.projectId, { drafts: toRecount });
      if (toWake.length > 0) deps.liveChangedUnder?.(toWake);
    }
    if (draftLinkChanges.length)
      await deps.arrivals.settleDraftChanges(list, draftLinkChanges, arrivals);
    if (arrivals.length) await deps.arrivals.settleArrivals(arrivals);
    if (liveChangedUnder.length > 0) deps.liveChangedUnder?.(liveChangedUnder);
    for (const documentId of reassigned) await deps.fileAccessChanges?.publish({ documentId });
    await testHook("treeList.afterRows");
    const committed = { listId, update };
    const owner = copy.pending;
    runAfterDrizzleCommit(async () => {
      if (copy.pending === owner) copy.pending = null;
      await testHook("treeList.afterCommit");
      if (movedDocuments.length > 0) deps.onDocumentLocationsChanged?.(movedDocuments);
      for (const listener of listeners) listener(committed);
    });
    return committed;
  }

  return {
    open: async ({ list, accountId }) => {
      const access = await listAccess(db, list, accountId);
      if (typeof access === "string") return access;
      const resolved = access.list;
      const listId =
        (await listIdOf(db, list)) ??
        (await runInDrizzleTransaction(
          db,
          { label: "tree_list.open", writeKeys: writeKeysForLists([resolved]) },
          async () => {
            const current = await listAccess(db, list, accountId);
            return typeof current === "string" ? null : ensureListId(db, current.list);
          },
        ));
      if (!listId) return "unknown";
      return {
        listId,
        permission: access.readOnlyWhy ? "read" : access.permission,
        readOnlyWhy: access.readOnlyWhy,
        projectId: resolved.kind === "account" ? undefined : resolved.projectId,
      };
    },

    readSince: async ({ listId, version }) => {
      const copy = copyOf(await storedSnapshot(currentDrizzleDb(db), listId));
      try {
        return {
          update:
            version.length > 0
              ? withVector(decodeDocVersion(version), (from) =>
                  copy.doc.export({ mode: "update", from }),
                )
              : copy.doc.export({ mode: "update" }),
          version: encodeDocVersion(docVersion(copy.doc)),
        };
      } finally {
        copy.doc.free();
      }
    },

    admit: async ({ list, accountId, update }) => {
      const access = await listAccess(db, list, accountId);
      if (typeof access === "string" || access.permission !== "write")
        throw new Error("The account cannot write this list");
      return withLists([access.list], async (tx, [held], owner) => {
        const { copy, listId } = held as Held;
        const current = await listAccess(tx, list, accountId);
        if (typeof current === "string" || current.permission !== "write")
          throw new Error("The account cannot write this list");
        const connection = await readConnection(tx, access.list, accountId);
        const before = docVersion(copy.doc);
        const earlierCount = listOf(copy.doc).recordCount();
        const admitted = admit(copy.writer, update, connection);
        if (unchanged(copy.doc, before)) return { committed: null };
        copy.pending = owner;
        const dropped = new Set(admitted.dropped);
        const live = admitted.records.filter((record) => !dropped.has(record.id));
        const failed = await claimNodeIds(tx, listId, live);
        const made = live.filter((record) => record.type !== "create" || !failed.has(record.node));
        return {
          committed: await commitChange(
            tx,
            access.list,
            copy,
            listId,
            before,
            made,
            [],
            made,
            earlierCount,
          ),
        };
      });
    },

    submit: ({ lists, make, reconcilePackageFiles }) =>
      withLists(lists, async (tx, held, owner) => {
        const marks = held.map(({ copy }) => ({
          before: docVersion(copy.doc),
          ops: listOf(copy.doc).recordCount(),
        }));
        const writers = held.map(({ copy, listId }) => ({ writer: copy.writer, list: listId }));
        const result = inOneTransaction(writers, 0, make);
        const gained = held.map((each, at) => {
          const mark = marks[at] as (typeof marks)[number];
          const all = listOf(each.copy.doc).records();
          return {
            held: each,
            before: mark.before,
            added: readRecords(all.slice(mark.ops)),
            earlier: readRecords(all.slice(0, mark.ops)),
          };
        });
        const changes = gained.filter(
          ({ held: each, before }) => !unchanged(each.copy.doc, before),
        );
        // Marked in this tick, before the first await: a read in this process then reloads
        // instead of seeing a copy ahead of the stored list.
        for (const { held: each } of changes) each.copy.pending = owner;
        const done = new Map<Held, CommittedTreeUpdate>();
        for (const { held: each, before, added, earlier } of changes) {
          const known = new Set(earlier.filter(isCreate).map((record) => record.node));
          const claimed = added.filter(isCreate).filter((record) => {
            const first = !known.has(record.node);
            known.add(record.node);
            return first;
          });
          done.set(
            each,
            await commitChange(
              tx,
              each.list,
              each.copy,
              each.listId,
              before,
              claimed,
              claimed,
              added,
              earlier.length,
              reconcilePackageFiles,
            ),
          );
        }
        return { committed: held.map((each) => done.get(each) ?? null), result };
      }),

    read: async ({ lists, view }) => {
      const tx = currentDrizzleDb(db);
      const held: Copy[] = [];
      try {
        const writers: ListWriter[] = [];
        for (const list of lists) {
          const listId = await listIdOf(tx, list);
          if (listId === null && (list.kind === "account" || list.kind === "project"))
            throw new Error("The list's project or account is gone");
          const copy = listId === null ? copyOf(null) : await viewCopy(tx, list, listId);
          if (listId === null) copy.retired = true;
          hold(copy);
          held.push(copy);
          writers.push({ writer: copy.writer, list: listId ?? "" });
        }
        return view(writers);
      } finally {
        for (const copy of held) release(copy);
      }
    },

    onCommitted(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    onListAdvanced(listener) {
      advancedListeners.add(listener);
      return () => advancedListeners.delete(listener);
    },

    listen: () =>
      db.listen(CHANNEL, (listId) => {
        for (const listener of advancedListeners) listener(listId);
      }),
  };
}
