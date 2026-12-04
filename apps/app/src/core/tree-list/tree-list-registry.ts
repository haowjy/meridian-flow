import { loroRoomName, type TreeListRef } from "@meridian/contracts/protocol";
import { userActor } from "@meridian/project-tree";
import { watchBounces } from "../project-tree/tree-bounces";
import { TreeListSession } from "./tree-list-session";

export type TreeListHandle = { readonly session: TreeListSession; release(): void };

export class TreeListRegistry {
  private readonly sessions = new Map<
    string,
    { session: TreeListSession; unwatch: () => void; holds: number }
  >();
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
      .filter(({ list }) => list.kind === "work-scratch" || list.kind === "lineage-scratch");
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

  acquire(list: TreeListRef): TreeListHandle {
    if (this.closed) throw new Error("The account's tree lists are closed");
    const key = loroRoomName({ kind: "tree", list });
    let entry = this.sessions.get(key);
    if (!entry) {
      const session = new TreeListSession(
        this.accountId,
        list,
        this.signedIn,
        this.accountChanged,
        this.onLocalWrite,
      );
      const stopBounces = watchBounces(session, userActor(this.accountId));
      const scratch = list.kind === "work-scratch" || list.kind === "lineage-scratch";
      const stopScratch = scratch ? session.subscribe(this.scratchChanged) : null;
      const unwatch = () => {
        stopBounces();
        stopScratch?.();
      };
      entry = { session, unwatch, holds: 0 };
      this.sessions.set(key, entry);
      if (scratch) this.scratchChanged();
    }
    entry.holds += 1;
    const held = entry;
    let released = false;
    return {
      session: held.session,
      release: () => {
        if (released) return;
        released = true;
        held.holds -= 1;
        if (held.holds === 0) {
          held.unwatch();
          held.session.close();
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
    for (const { session, unwatch } of this.sessions.values()) {
      unwatch();
      session.close();
    }
    this.sessions.clear();
  }
}
