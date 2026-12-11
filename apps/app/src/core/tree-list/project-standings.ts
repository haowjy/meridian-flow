import type { TreeListRef } from "@meridian/contracts/protocol";
import {
  type DocumentStanding,
  listIsReadable,
  standingAcross,
  standingIn,
} from "@/core/tree-list/standing";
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

const WAITING: DocumentStanding = { kind: "waiting" };

export class ProjectStandings {
  private readonly projects = new Map<string, Watched>();

  constructor(
    private readonly lists: TreeListRegistry,
    private readonly accountId: string,
  ) {}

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

  whenReadable(projectId: string, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      let stop = () => {};
      const settle = (ready: boolean) => {
        if (!ready && !signal?.aborted) return;
        stop();
        if (ready) resolve();
        else reject(signal?.reason);
      };
      const check = () => {
        const watched = this.projects.get(projectId);
        const projectStatus = watched?.handle.session?.getSnapshot().status ?? "waiting";
        const accountStatus = watched?.account.session?.getSnapshot().status ?? "waiting";
        settle(listIsReadable(projectStatus) && listIsReadable(accountStatus));
      };
      stop = this.watch(projectId, check);
      signal?.addEventListener("abort", () => settle(false), { once: true });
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
        for (const session of this.lists.scratchSessions()) {
          const placed = standingIn(
            { snapshot: session.getSnapshot(), projection: session.replay() },
            documentId,
          );
          if (placed.kind === "waiting") {
            waiting = true;
            continue;
          }
          if (placed.kind === "not-in-list") continue;
          answer = placed;
          break;
        }
        if (answer.kind === "not-in-list" && waiting) return WAITING;
      }
      if (!draftId) watched.answers.set(documentId, answer);
    }
    return answer;
  }

  async standingInList(
    list: TreeListRef,
    documentId: string,
    draftId?: string,
    signal?: AbortSignal,
  ): Promise<DocumentStanding> {
    if (signal?.aborted) throw signal.reason;
    const handle = this.lists.acquire(list);
    try {
      const read = (): DocumentStanding => {
        const session = handle.session;
        if (!session) return WAITING;
        const snapshot = session.getSnapshot();
        if (snapshot.status === "denied") return { kind: "not-in-list" };
        return standingIn(
          {
            snapshot,
            projection: session.replay(),
            replayDraft: (id: string) => session.replay({ draft: id }),
          },
          documentId,
          draftId,
        );
      };
      const immediate = read();
      if (immediate.kind !== "waiting") return immediate;
      return await new Promise<DocumentStanding>((resolve, reject) => {
        let stop = () => {};
        const finish = (answer?: DocumentStanding) => {
          stop();
          signal?.removeEventListener("abort", onAbort);
          if (answer) resolve(answer);
          else reject(signal?.reason);
        };
        const onAbort = () => finish();
        const check = () => {
          if (signal?.aborted) {
            finish();
            return;
          }
          const next = read();
          if (next.kind !== "waiting") finish(next);
        };
        stop = handle.subscribe(check);
        signal?.addEventListener("abort", onAbort, { once: true });
        check();
      });
    } finally {
      handle.release();
    }
  }

  inProjectList(projectId: string, documentId: string): boolean {
    return this.projects.get(projectId)?.handle.session?.replay().nodes.has(documentId) ?? false;
  }

  status(projectId: string): TreeListSnapshot["status"] {
    return this.projects.get(projectId)?.handle.session?.getSnapshot().status ?? "waiting";
  }
}
