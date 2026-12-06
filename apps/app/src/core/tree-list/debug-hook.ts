import { parseLoroRoomName, type TreeListRef } from "@meridian/contracts/protocol";
import {
  LIVE,
  listRecords,
  projectedRows,
  ROOT,
  replayView,
  TreeWriter,
  userActor,
} from "@meridian/project-tree";
import { DEBUG_FEATURE_ALLOWED } from "../debug-gate";
import type { TreeListHandle, TreeListRegistry } from "./tree-list-registry";

type Api = {
  open(kind: TreeListRef["kind"], id: string): Promise<unknown>;
  read(kind: TreeListRef["kind"], id: string): unknown;
  append(kind: TreeListRef["kind"], id: string, sourceId: string, name: string): string;
  appendForged(kind: TreeListRef["kind"], id: string): void;
  close(): void;
};

declare global {
  interface Window {
    __meridianTreeList?: Api;
  }
}

export function installTreeListDebugHook(
  accountId: string,
  registry: TreeListRegistry,
): () => void {
  if (!DEBUG_FEATURE_ALLOWED || typeof window === "undefined") return () => undefined;
  const handles = new Map<string, TreeListHandle>();
  const handleOf = (kind: TreeListRef["kind"], id: string) => {
    const key = `${kind}:${id}`;
    let handle = handles.get(key);
    if (!handle) {
      const room = parseLoroRoomName(`tree:${key}`);
      if (room?.kind !== "tree") throw new Error("Invalid tree room");
      handle = registry.acquire(room.list);
      handles.set(key, handle);
    }
    return handle;
  };
  const read = (kind: TreeListRef["kind"], id: string) => {
    const { session } = handleOf(kind, id);
    const { doc, status, readOnly } = session.getSnapshot();
    const live = doc ? replayView(doc, LIVE) : session.replay(LIVE);
    const rows = [...projectedRows(live).values()].map((row) => ({
      id: row.id,
      name: row.name,
      parent: row.parentId,
      deleted: row.deleted,
    }));
    return {
      status,
      readOnly,
      peer: doc?.peerIdStr ?? "",
      records: doc ? listRecords(doc).length : 0,
      dropped: live.dropped.map(({ record, reason }) => ({
        type: record.type,
        node: record.node,
        ...("name" in record ? { name: record.name } : {}),
        reason,
      })),
      rows,
    };
  };
  const api: Api = {
    async open(kind, id) {
      await handleOf(kind, id).session.loaded;
      return read(kind, id);
    },
    read,
    append(kind, id, sourceId, name) {
      const { doc } = handleOf(kind, id).session.getSnapshot();
      if (!doc) throw new Error("Tree list is still loading.");
      return new TreeWriter(doc).create(LIVE, userActor(accountId), {
        kind: "document",
        name,
        parent: ROOT,
        filetype: "markdown",
      }).id;
    },
    appendForged(kind, id) {
      const { doc } = handleOf(kind, id).session.getSnapshot();
      if (!doc) throw new Error("Tree list is still loading.");
      const node = crypto.randomUUID();
      new TreeWriter(doc).purge(userActor(accountId), { id: crypto.randomUUID(), node }, [node]);
    },
    close() {
      for (const handle of handles.values()) handle.release();
      handles.clear();
    },
  };
  window.__meridianTreeList = api;
  return () => {
    api.close();
    if (window.__meridianTreeList === api) delete window.__meridianTreeList;
  };
}
