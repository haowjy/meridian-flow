import { loroRoomName, type TreeListRef } from "@meridian/contracts/protocol";
import { userActor } from "@meridian/project-tree";
import { watchBounces } from "../project-tree/tree-bounces";
import type { CollabRuntime } from "../transport/collab-runtime";
import { cachedCollabRuntime, loadCollabRuntime } from "../transport/load-collab-runtime";
import { TreeListSession } from "./tree-list-session";

export type TreeListHandle = {
  readonly list: TreeListRef;
  readonly session: TreeListSession | null;
  readonly ready: Promise<TreeListSession | null>;
  subscribe(listener: () => void): () => void;
  release(): void;
};

type Entry = {
  list: TreeListRef;
  session: TreeListSession | null;
  unwatch: (() => void) | null;
  holds: number;
  listeners: Set<() => void>;
  ready: Promise<TreeListSession | null>;
};

export class TreeListRegistry {
  private readonly sessions = new Map<string, Entry>();
  private closed = false;
  private readonly scratchListeners = new Set<() => void>();
  private revision = 0;
  private scratchChanged = () => {
    this.revision += 1;
    for (const listener of this.scratchListeners) listener();
  };
  scratchRevision = () => this.revision;
  subscribeScratch = (listener: () => void) => {
    this.scratchListeners.add(listener);
    return () => {
      this.scratchListeners.delete(listener);
    };
  };
  scratchSessions() {
    return [...this.sessions.values()]
      .map(({ session }) => session)
      .filter(
        (session): session is TreeListSession =>
          session !== null &&
          (session.list.kind === "work-scratch" || session.list.kind === "lineage-scratch"),
      );
  }
  opened(list: TreeListRef) {
    return this.sessions.get(loroRoomName({ kind: "tree", list }))?.session ?? null;
  }

  constructor(
    private readonly accountId: string,
    private readonly signedIn: () => boolean,
    private readonly accountChanged: () => void,
    private readonly onLocalWrite: () => void,
  ) {}

  private startSession(key: string, entry: Entry, runtime: CollabRuntime): TreeListSession | null {
    if (this.closed || this.sessions.get(key) !== entry) return null;
    if (entry.session) return entry.session;
    const session = new TreeListSession(
      runtime,
      this.accountId,
      entry.list,
      this.signedIn,
      this.accountChanged,
      this.onLocalWrite,
    );
    const stopBounces = watchBounces(session, userActor(this.accountId));
    const scratch = entry.list.kind === "work-scratch" || entry.list.kind === "lineage-scratch";
    const stopScratch = scratch ? session.subscribe(this.scratchChanged) : null;
    const stopForward = session.subscribe(() => {
      for (const listener of [...entry.listeners]) listener();
    });
    entry.session = session;
    entry.unwatch = () => {
      stopBounces();
      stopScratch?.();
      stopForward();
    };
    if (scratch) this.scratchChanged();
    for (const listener of [...entry.listeners]) listener();
    return session;
  }

  acquire(list: TreeListRef): TreeListHandle {
    if (this.closed) throw new Error("The account's tree lists are closed");
    const key = loroRoomName({ kind: "tree", list });
    let entry = this.sessions.get(key);
    if (!entry) {
      const runtime = cachedCollabRuntime();
      const created: Entry = {
        list,
        session: null,
        unwatch: null,
        holds: 0,
        listeners: new Set(),
        ready: Promise.resolve(null),
      };
      this.sessions.set(key, created);
      if (runtime) {
        const session = this.startSession(key, created, runtime);
        created.ready = Promise.resolve(session);
      } else {
        created.ready = loadCollabRuntime().then((rt) => this.startSession(key, created, rt));
        // Callers that only subscribe to `handle` never await `ready`; report load failures once.
        void created.ready.catch(reportError);
      }
      entry = created;
    }
    entry.holds += 1;
    const held = entry;
    let released = false;
    return {
      list,
      get session() {
        return held.session;
      },
      get ready() {
        return held.ready;
      },
      subscribe(listener: () => void) {
        held.listeners.add(listener);
        return () => {
          held.listeners.delete(listener);
        };
      },
      release: () => {
        if (released) return;
        released = true;
        held.holds -= 1;
        if (held.holds === 0) {
          held.unwatch?.();
          held.session?.close();
          held.listeners.clear();
          this.sessions.delete(key);
          if (list.kind === "work-scratch" || list.kind === "lineage-scratch")
            this.scratchChanged();
        }
      },
    };
  }

  get account(): TreeListRef {
    return { kind: "account", userId: this.accountId };
  }

  close() {
    this.closed = true;
    for (const entry of this.sessions.values()) {
      entry.unwatch?.();
      entry.session?.close();
      entry.listeners.clear();
    }
    this.sessions.clear();
  }
}
