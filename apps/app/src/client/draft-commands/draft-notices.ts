import type { SkippedPressList } from "@meridian/contracts/drafts";
import type { TreeLocation } from "@/lib/tree-address";

export type NoticeSurface =
  | { kind: "changes" }
  | { kind: "strip"; threadId: string | null }
  | { kind: "page"; documentId: string; draftId: string | null }
  | { kind: "landing" }
  | { kind: "reply"; verdict: "undo" | "redo" };

export const deleteNoticeKey = (projectId: string) => `delete:${projectId}`;

type DiscardSubject =
  | { kind: "draft" | "change" | "draft-deleted"; name: string }
  | { kind: "drafts"; count: number };

type Base = {
  id: number;
  projectId: string;
  draftId: string;
  surface: NoticeSurface;
  skippedLists?: readonly SkippedPressList[];
};

export const workNoticeKey = (workId: string) => `work:${workId}`;
export const listNoticeKey = (key: string, listId?: string | null) =>
  listId ? `${key}:${listId}` : key;

type RestoreNotice = Base & {
  kind: "restored";
  count: number;
  documentsOnly: boolean;
  dismiss(): void;
};

type Removal = Base & {
  documentIds: readonly string[];
  left: { landed: string | null } | null;
  dismiss(): void;
};

type DeleteNotice = Removal & {
  kind: "deleted";
  name: string;
  count: number;
};

export type DraftNotice =
  | RestoreNotice
  | DeleteNotice
  | (Removal & {
      kind: "discarded";
      subject: DiscardSubject;
      status: "ready" | "undoing";
      undo(): Promise<void>;
    })
  | (Base & {
      kind: "applied";
      documents: readonly { name: string; location: TreeLocation | null }[];
      change: boolean;
      trashed: number;
      undo(): void;
      dismiss(): void;
    });

type DiscardInput = Omit<Base, "id"> & {
  scope: "draft" | "change" | "draft-deleted";
  name: string;
  count?: number;
  documentIds: readonly string[];
  undo(): boolean | Promise<boolean>;
};

export class DraftNotices {
  private readonly notices = new Map<string, DraftNotice>();
  private readonly listeners = new Set<() => void>();
  private readonly shownPages = new Map<string, number>();
  private nextId = 1;
  private revision = 0;
  private closed = false;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.revision;

  get(draftId: string): DraftNotice | null {
    return this.notices.get(draftId) ?? null;
  }

  forDocument(
    projectId: string,
    documentId: string | null,
    draftId: string | null = null,
  ): DraftNotice | null {
    for (const notice of this.notices.values()) {
      if (notice.projectId !== projectId) continue;
      const { surface } = notice;
      const left = "left" in notice ? notice.left : null;
      if (
        surface.kind === "page"
          ? (left ? left.landed : surface.documentId) === documentId &&
            (surface.draftId === null || surface.draftId === draftId)
          : surface.kind === "landing" && documentId === null
      )
        return notice;
    }
    return null;
  }

  removing(documentId: string): DraftNotice | null {
    for (const notice of this.notices.values())
      if ("documentIds" in notice && notice.documentIds.includes(documentId)) return notice;
    return null;
  }

  showPage(documentId: string, draftId: string): () => void {
    const key = `${documentId}\n${draftId}`;
    this.shownPages.set(key, (this.shownPages.get(key) ?? 0) + 1);
    return () => {
      const hosts = (this.shownPages.get(key) ?? 1) - 1;
      if (hosts > 0) {
        this.shownPages.set(key, hosts);
        return;
      }
      this.shownPages.delete(key);
      // A page moving to another host is let go and taken up in one commit: decide after it.
      queueMicrotask(() => {
        if (this.shownPages.has(key)) return;
        for (const notice of [...this.notices.values()])
          if (
            notice.surface.kind === "page" &&
            notice.surface.documentId === documentId &&
            notice.surface.draftId === draftId
          )
            this.end(notice.draftId, notice.id);
      });
    };
  }

  end(draftId: string, id?: number) {
    const notice = this.notices.get(draftId);
    if (!notice || (id !== undefined && notice.id !== id)) return;
    this.notices.delete(draftId);
    this.publish();
  }

  showApplied(
    input: Omit<Extract<DraftNotice, { kind: "applied" }>, "id" | "kind" | "dismiss">,
  ): number | null {
    if (this.closed) return null;
    const id = this.nextId++;
    this.notices.set(input.draftId, {
      ...input,
      kind: "applied",
      id,
      dismiss: () => this.end(input.draftId, id),
    });
    this.publish();
    return id;
  }

  showRestored(input: Omit<RestoreNotice, "id" | "kind" | "dismiss">): number | null {
    if (this.closed) return null;
    const id = this.nextId++;
    this.notices.set(input.draftId, {
      ...input,
      kind: "restored",
      id,
      dismiss: () => this.end(input.draftId, id),
    });
    this.publish();
    return id;
  }

  showDiscard({ undo, scope, name, count = 1, ...input }: DiscardInput): number | null {
    if (this.closed) return null;
    const id = this.nextId++;
    const { draftId } = input;
    this.notices.set(draftId, {
      ...input,
      kind: "discarded",
      id,
      left: null,
      status: "ready",
      subject: count === 1 ? { kind: scope, name } : { kind: "drafts", count },
      undo: async () => {
        if (!this.setStatus(draftId, id, "undoing")) return;
        if (await undo()) this.end(draftId, id);
        else this.setStatus(draftId, id, "ready");
      },
      dismiss: () => this.end(draftId, id),
    });
    this.publish();
    return id;
  }

  showDelete(input: Omit<DeleteNotice, "id" | "kind" | "left" | "dismiss">): number | null {
    if (this.closed) return null;
    const id = this.nextId++;
    this.notices.set(input.draftId, {
      ...input,
      kind: "deleted",
      id,
      left: null,
      dismiss: () => this.end(input.draftId, id),
    });
    this.publish();
    return id;
  }

  landed(draftId: string, id: number, landing: { documentId: string | null } | null) {
    if (!landing) return this.end(draftId, id);
    const notice = this.notices.get(draftId);
    if (notice?.id !== id || !("left" in notice)) return;
    this.notices.set(draftId, { ...notice, left: { landed: landing.documentId } });
    this.publish();
  }

  endProject(projectId: string) {
    const leaving = [...this.notices.values()].filter((notice) => notice.projectId === projectId);
    for (const notice of leaving) {
      this.notices.delete(notice.draftId);
    }
    if (leaving.length) this.publish();
  }

  close() {
    this.closed = true;
    this.notices.clear();
    this.publish();
  }

  private setStatus(draftId: string, id: number, status: "ready" | "undoing"): boolean {
    const notice = this.notices.get(draftId);
    if (notice?.id !== id || notice.kind !== "discarded" || notice.status === status) return false;
    this.notices.set(draftId, { ...notice, status });
    this.publish();
    return true;
  }

  private publish() {
    this.revision++;
    for (const listener of this.listeners) listener();
  }
}
