import { type DocumentStanding, standingAcross, standingIn } from "@/core/tree-list/standing";
import type { TreeListHandle, TreeListRegistry } from "@/core/tree-list/tree-list-registry";
import type { TreeListSnapshot } from "@/core/tree-list/tree-list-session";

type Watched = {
  handle: TreeListHandle;
  account: TreeListHandle;
  holds: number;
  listeners: Set<() => void>;
  answers: Map<string, DocumentStanding>;
  stop(): void;
};

type MountSync = {
  holds: number;
  resolved: boolean;
  handles: Map<string, { handle: TreeListHandle; stop: () => void }>;
};

const WAITING: DocumentStanding = { kind: "waiting" };

export type KnownStanding = Exclude<DocumentStanding, { kind: "waiting" }>;

export class ProjectStandings {
  private readonly projects = new Map<string, Watched>();
  private readonly mounts = new Map<string, MountSync>();

  constructor(
    private readonly lists: TreeListRegistry,
    private readonly accountId: string,
  ) {}

  private notify(projectId: string): void {
    const watched = this.projects.get(projectId);
    if (!watched) return;
    watched.answers = new Map();
    for (const each of [...watched.listeners]) each();
  }

  beginMountSync(projectId: string): () => void {
    let sync = this.mounts.get(projectId);
    if (!sync) {
      sync = { holds: 0, resolved: false, handles: new Map() };
      this.mounts.set(projectId, sync);
    }
    sync.holds += 1;
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      const current = this.mounts.get(projectId);
      if (!current) return;
      current.holds -= 1;
      if (current.holds === 0) {
        for (const entry of current.handles.values()) {
          entry.stop();
          entry.handle.release();
        }
        current.handles.clear();
        this.mounts.delete(projectId);
        this.notify(projectId);
      }
    };
  }

  setMounts(projectId: string, targetSpaceIds: readonly string[] | null): void {
    const sync = this.mounts.get(projectId);
    if (!sync) return;
    let changed = false;
    if (targetSpaceIds === null) {
      if (sync.resolved) {
        sync.resolved = false;
        changed = true;
      }
    } else {
      if (!sync.resolved) {
        sync.resolved = true;
        changed = true;
      }
      const next = new Set(targetSpaceIds.filter((id) => id !== projectId));
      for (const [id, entry] of [...sync.handles.entries()]) {
        if (next.has(id)) continue;
        entry.stop();
        entry.handle.release();
        sync.handles.delete(id);
        changed = true;
      }
      for (const id of next) {
        if (sync.handles.has(id)) continue;
        const handle = this.lists.acquire({ kind: "project", projectId: id });
        const stop = handle.subscribe(() => this.notify(projectId));
        sync.handles.set(id, { handle, stop });
        changed = true;
      }
    }
    if (changed) this.notify(projectId);
  }

  watch(projectId: string, listener: () => void): () => void {
    let watched = this.projects.get(projectId);
    if (!watched) {
      const handle = this.lists.acquire({ kind: "project", projectId });
      const account = this.lists.acquire({ kind: "account", userId: this.accountId });
      const changed = () => {
        entry.answers = new Map();
        for (const each of [...entry.listeners]) each();
      };
      const stopProject = handle.subscribe(changed);
      const stopAccount = account.subscribe(changed);
      const stopScratch = this.lists.subscribeScratch(changed);
      const entry: Watched = {
        handle,
        account,
        holds: 0,
        listeners: new Set(),
        answers: new Map(),
        stop: () => {
          stopProject();
          stopAccount();
          stopScratch();
        },
      };
      this.projects.set(projectId, entry);
      watched = entry;
    }
    const held = watched;
    held.holds += 1;
    held.listeners.add(listener);
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      held.listeners.delete(listener);
      held.holds -= 1;
      if (held.holds === 0) {
        held.stop();
        held.handle.release();
        held.account.release();
        this.projects.delete(projectId);
      }
    };
  }

  whenKnown(
    projectId: string,
    documentId: string,
    { draftId, signal }: { draftId?: string; signal?: AbortSignal } = {},
  ): Promise<KnownStanding> {
    return new Promise((resolve, reject) => {
      let stop = () => {};
      const check = () => {
        if (signal?.aborted) {
          stop();
          reject(signal.reason);
          return;
        }
        const answer = this.standing(projectId, documentId, draftId);
        if (answer.kind === "waiting") return;
        stop();
        resolve(answer);
      };
      stop = this.watch(projectId, check);
      signal?.addEventListener("abort", check, { once: true });
      check();
    });
  }

  standing(projectId: string, documentId: string, draftId?: string): DocumentStanding {
    const watched = this.projects.get(projectId);
    if (!watched) return WAITING;
    const projectSession = watched.handle.session;
    const accountSession = watched.account.session;
    if (!projectSession || !accountSession) return WAITING;
    let answer = draftId ? undefined : watched.answers.get(documentId);
    if (!answer) {
      const list = (session: NonNullable<TreeListHandle["session"]>) => ({
        snapshot: session.getSnapshot(),
        projection: session.replay(),
        replayDraft: (draftId: string) => session.replay({ draft: draftId }),
      });
      answer = standingAcross(list(projectSession), list(accountSession), documentId, draftId);
      if (answer.kind === "not-in-list") {
        let waiting = false;
        const mountSync = this.mounts.get(projectId);
        if (mountSync) {
          if (!mountSync.resolved) {
            waiting = true;
          } else {
            for (const { handle } of mountSync.handles.values()) {
              const session = handle.session;
              if (!session) {
                waiting = true;
                continue;
              }
              const snapshot = session.getSnapshot();
              if (snapshot.status === "denied") continue;
              const placed = standingIn(list(session), documentId, draftId, "space");
              if (placed.kind === "waiting") {
                waiting = true;
                continue;
              }
              if (placed.kind === "not-in-list") continue;
              answer = placed;
              break;
            }
          }
        }
        if (answer.kind === "not-in-list") {
          for (const session of this.lists.scratchSessions()) {
            const snapshot = session.getSnapshot();
            if (snapshot.status === "denied") continue;
            const placed = standingIn({ snapshot, projection: session.replay() }, documentId);
            if (placed.kind === "waiting" || placed.kind === "not-in-list") continue;
            answer = placed;
            break;
          }
        }
        if (answer.kind === "not-in-list" && waiting) return WAITING;
      }
      if (!draftId) watched.answers.set(documentId, answer);
    }
    return answer;
  }

  inProjectList(projectId: string, documentId: string): boolean {
    return this.projects.get(projectId)?.handle.session?.replay().nodes.has(documentId) ?? false;
  }

  status(projectId: string): TreeListSnapshot["status"] {
    return this.projects.get(projectId)?.handle.session?.getSnapshot().status ?? "waiting";
  }
}
