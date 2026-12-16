import type { SkippedPressList } from "@meridian/contracts/drafts";
import type { SidebarSection } from "@/client/project-shell/store";
import type { TreeLocation } from "@/lib/tree-address";

export type NoticeSurface =
  | { kind: "changes" }
  | { kind: "strip"; threadId: string | null }
  | { kind: "page"; documentId: string; draftId: string | null }
  | { kind: "landing" }
  | { kind: "packages" }
  | { kind: "sidebar"; section: SidebarSection }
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
  undo?(): void;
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
  private current: DraftNotice | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly shownPages = new Map<string, number>();
  private nextId = 1;
  private closed = false;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  get(draftId: string): DraftNotice | null {
    return this.current?.draftId === draftId ? this.current : null;
  }

  forDocument(
    projectId: string,
    documentId: string | null,
    draftId: string | null = null,
  ): DraftNotice | null {
    const notice = this.current;
    if (!notice || notice.projectId !== projectId) return null;
    const { surface } = notice;
    const left = "left" in notice ? notice.left : null;
    const matches =
      surface.kind === "page"
        ? (left ? left.landed : surface.documentId) === documentId &&
          (surface.draftId === null || surface.draftId === draftId)
        : surface.kind === "landing" && documentId === null;
    return matches ? notice : null;
  }

  removing(documentId: string): DraftNotice | null {
    const notice = this.current;
    return notice && "documentIds" in notice && notice.documentIds.includes(documentId)
      ? notice
      : null;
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
        const notice = this.current;
        if (
          notice?.surface.kind === "page" &&
          notice.surface.documentId === documentId &&
          notice.surface.draftId === draftId
        )
          this.clear();
      });
    };
  }

  end(id: number) {
    if (this.current?.id === id) this.clear();
  }

  showApplied(
    input: Omit<Extract<DraftNotice, { kind: "applied" }>, "id" | "kind" | "dismiss">,
  ): number | null {
    if (this.closed) return null;
    const id = this.nextId++;
    this.current = {
      ...input,
      kind: "applied",
      id,
      dismiss: () => this.end(id),
    };
    this.publish();
    return id;
  }

  showRestored(input: Omit<RestoreNotice, "id" | "kind" | "dismiss">): number | null {
    if (this.closed) return null;
    const id = this.nextId++;
    this.current = {
      ...input,
      kind: "restored",
      id,
      dismiss: () => this.end(id),
    };
    this.publish();
    return id;
  }

  showDiscard({ undo, scope, name, count = 1, ...input }: DiscardInput): number | null {
    if (this.closed) return null;
    const id = this.nextId++;
    this.current = {
      ...input,
      kind: "discarded",
      id,
      left: null,
      status: "ready",
      subject: count === 1 ? { kind: scope, name } : { kind: "drafts", count },
      undo: async () => {
        if (!this.setStatus(id, "undoing")) return;
        if (await undo()) this.end(id);
        else this.setStatus(id, "ready");
      },
      dismiss: () => this.end(id),
    };
    this.publish();
    return id;
  }

  showDelete(input: Omit<DeleteNotice, "id" | "kind" | "left" | "dismiss">): number | null {
    if (this.closed) return null;
    const id = this.nextId++;
    this.current = {
      ...input,
      kind: "deleted",
      id,
      left: null,
      dismiss: () => this.end(id),
    };
    this.publish();
    return id;
  }

  landed(id: number, landing: { documentId: string | null } | null) {
    if (!landing) return this.end(id);
    const notice = this.current;
    if (notice?.id !== id || !("left" in notice)) return;
    this.current = { ...notice, left: { landed: landing.documentId } };
    this.publish();
  }

  endProject(projectId: string) {
    if (this.current?.projectId === projectId) this.clear();
  }

  clear = () => {
    if (!this.current) return;
    this.current = null;
    this.publish();
  };

  close() {
    this.closed = true;
    this.clear();
  }

  private setStatus(id: number, status: "ready" | "undoing"): boolean {
    const notice = this.current;
    if (notice?.id !== id || notice.kind !== "discarded" || notice.status === status) return false;
    this.current = { ...notice, status };
    this.publish();
    return true;
  }

  private publish() {
    for (const listener of this.listeners) listener();
  }
}
