import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import type { TreeListRef } from "@meridian/contracts/protocol";
import type { TreeWriter } from "@meridian/project-tree";

/**
 * A list is one project's, or one account's (`~/`). Its id is the owner's `tree_list_id`, a
 * column of its own, never the owner's id or a node's; its snapshot row is `tree:<list id>`.
 */
export type TreeOwner = Extract<TreeListRef, { kind: "project" | "account" }>;

export type TreeList = TreeListRef extends infer Ref
  ? Ref extends { kind: "work-scratch" | "lineage-scratch" }
    ? Ref & { projectId: string }
    : Ref
  : never;

export function writeKeysForLists(lists: readonly TreeList[]) {
  return {
    projects: lists.flatMap((list) => (list.kind !== "account" ? [list.projectId] : [])),
    accounts: lists.flatMap((list) => (list.kind === "account" ? [list.userId] : [])),
  };
}

export type ListWriter = { writer: TreeWriter; list: string };

export type ServerChange<T> = (lists: readonly ListWriter[]) => T;

/**
 * Thrown by a `make` that decides, after reading the copy, that it cannot go ahead (a name
 * taken, a stale address). Nothing it made is stored and the copies are reloaded; the store
 * rethrows it for the caller to answer. `reason` is the caller's own to type.
 */
export class TreeRefusal<R = unknown> extends Error {
  constructor(readonly reason: R) {
    super("The tree change was refused");
  }
}

export type CommittedTreeUpdate = {
  listId: string;
  /** The Loro update of the client's new records, with the stamps the server appended after them. */
  update: Uint8Array;
};

export type TreeListOpening =
  | {
      listId: string;
      permission: "read" | "write";
      readOnlyWhy?: ClosedOwnerWhy;
      projectId?: string;
    }
  | "unknown"
  | "denied";

/** What `admit` stored; null when the list already held every item. */
export type AdmitResult = { committed: CommittedTreeUpdate | null };

export interface TreeListStore {
  /**
   * The id of the list, `unknown` when its owner hasn't landed yet, or `denied` when
   * this account cannot access the list. The owner decides, never a document.
   */
  open(input: { list: TreeListRef; accountId: string }): Promise<TreeListOpening>;
  /**
   * The stored list past `version` (an encoded Loro version vector; empty for none) as one
   * update, and the stored list's version. Read without a write key: every commit stores the
   * whole list.
   */
  readSince(input: {
    listId: string;
    version: Uint8Array;
  }): Promise<{ update: Uint8Array; version: Uint8Array }>;
  /**
   * Admits a client's Loro update for the connection of `accountId`, as sent: the stamp `dropped`
   * on records naming a purged draft or source, then the stored list and the rows it changes. Throws
   * Loro's import error for bytes that are no Loro update; nothing is stored. A create whose node
   * id is another's has no row.
   */
  admit(input: { list: TreeListRef; accountId: string; update: Uint8Array }): Promise<AdmitResult>;
  /**
   * Makes records the server wants in one or several lists, in the caller's transaction when
   * there is one (a document command's), else in one of its own. The transaction runner
   * takes or checks each list owner's write key. The records and their projected rows commit
   * together, then the updates reach `onCommitted`. `make` does no I/O. `committed` has an entry
   * per list, in the caller's order, null where the list gained nothing.
   */
  submit<T>(input: {
    lists: readonly TreeList[];
    make: ServerChange<T>;
    /** Package reconciliation already scopes its deletes and records its own inverse. */
    reconcilePackageFiles?: boolean;
  }): Promise<{ committed: readonly (CommittedTreeUpdate | null)[]; result: T }>;
  /**
   * Reads the lists' replays as stored, without a key: every row a commit made is
   * there, and a change in this process that has not committed is not. `view` changes nothing.
   * Hold the owner keys when the answer must not change before the transaction
   * ends.
   */
  read<T>(input: { lists: readonly TreeList[]; view: ServerChange<T> }): Promise<T>;
  /** Called after each commit that added to a list, for whoever sends it to the other clients. */
  onCommitted(listener: (committed: CommittedTreeUpdate) => void): () => void;
  /**
   * Called with the list's id once any server process has committed a change to it: a room that
   * holds the list reads what it lacks. Only commits are announced, never a rollback.
   */
  onListAdvanced(listener: (listId: string) => void): () => void;
}
