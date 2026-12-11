import { loroRoomName, type TreeListRef } from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import type { ProjectStandings } from "@/core/tree-list/project-standings";
import type { DocumentSession } from "./document-session";
import type {
  DocumentSessionLease,
  DocumentSessionRegistryPort,
} from "./document-session-registry";

export interface LiveDocumentBinding {
  readonly projectId: ProjectId;
  readonly documentId: DocumentId;
  readonly session: DocumentSession;
  subscribeSession(listener: (session: DocumentSession) => void): () => void;
  readonly local?: true;
  release(): void;
}

export interface AdmittedLiveDocument {
  readonly projectId: ProjectId;
  readonly documentId: DocumentId;
  bind(ownerId: string): Promise<LiveDocumentBinding>;
}

export type ProjectDocumentLiveOpenResult =
  | { kind: "opened"; admission: AdmittedLiveDocument }
  | { kind: "cancelled" }
  | { kind: "not-editable" }
  | {
      kind: "unavailable";
      reason: "deleted" | "authority-unavailable" | "not-visible" | "indeterminate" | "failed";
    };

export type ProjectDocumentLiveOpenRequest = {
  projectId: ProjectId;
  documentId: DocumentId;
  trashed?: true;
  draftId?: string;
  list?: TreeListRef;
  signal?: AbortSignal;
};

export class ProjectDocumentLiveOpener {
  constructor(
    private readonly dependencies: {
      registry: Pick<
        DocumentSessionRegistryPort,
        "admit" | "retain" | "get" | "release" | "restartUnavailableRoom" | "observeReplacement"
      >;
      standings: Pick<ProjectStandings, "standing" | "whenReadable"> & {
        watch?: ProjectStandings["watch"];
        standingInList?: ProjectStandings["standingInList"];
      };
      epochSignal: AbortSignal;
    },
  ) {}

  async open(input: ProjectDocumentLiveOpenRequest): Promise<ProjectDocumentLiveOpenResult> {
    const { projectId, documentId, draftId, list, signal } = input;
    const cancelled = () => signal?.aborted || this.dependencies.epochSignal.aborted;
    if (cancelled()) return { kind: "cancelled" };
    let standing: ReturnType<ProjectStandings["standing"]>;
    if (list && this.dependencies.standings.standingInList) {
      try {
        standing = await this.dependencies.standings.standingInList(
          list,
          documentId,
          draftId,
          signal,
        );
      } catch {
        return cancelled() ? { kind: "cancelled" } : { kind: "unavailable", reason: "failed" };
      }
    } else {
      // Hold a watch across the check so opening a document in a mounted Space doesn't drop its
      // ProjectStandings entry between whenReadable() and standing().
      const stopWatching = this.dependencies.standings.watch?.(projectId, () => undefined);
      try {
        standing = this.dependencies.standings.standing(projectId, documentId, draftId);
        if (standing.kind === "waiting") {
          try {
            await this.dependencies.standings.whenReadable(projectId, signal);
          } catch {
            return cancelled() ? { kind: "cancelled" } : { kind: "unavailable", reason: "failed" };
          }
          standing = this.dependencies.standings.standing(projectId, documentId, draftId);
        }
      } finally {
        stopWatching?.();
      }
    }
    if (cancelled()) return { kind: "cancelled" };
    switch (standing.kind) {
      case "purged":
        return { kind: "unavailable", reason: "deleted" };
      case "in-trash":
        if (!input.trashed) return { kind: "unavailable", reason: "deleted" };
        if (standing.node.kind !== "document") return { kind: "not-editable" };
        break;
      case "not-in-list":
      case "waiting":
        return { kind: "unavailable", reason: "not-visible" };
      case "in-draft":
      case "in-tree":
        if (standing.kind === "in-draft" && draftId !== standing.draftId)
          return { kind: "unavailable", reason: "not-visible" };
        if (standing.node.kind !== "document") return { kind: "not-editable" };
    }
    try {
      return {
        kind: "opened",
        admission: this.capability(
          this.dependencies.registry.admit(projectId, documentId, input.draftId),
        ),
      };
    } catch {
      return cancelled() ? { kind: "cancelled" } : { kind: "unavailable", reason: "failed" };
    }
  }

  private capability(lease: DocumentSessionLease): AdmittedLiveDocument {
    const registry = this.dependencies.registry;
    return Object.freeze({
      projectId: lease.projectId,
      documentId: lease.documentId,
      async bind(ownerId: string): Promise<LiveDocumentBinding> {
        registry.retain(ownerId, [lease]);
        try {
          let session = await registry.get(lease);
          if (await registry.restartUnavailableRoom(lease)) session = await registry.get(lease);
          let released = false;
          const listeners = new Set<(session: DocumentSession) => void>();
          const stopObserving = registry.observeReplacement(
            loroRoomName(lease.room),
            (replacement) => {
              session = replacement;
              for (const listener of [...listeners]) listener(replacement);
            },
          );
          return Object.freeze({
            projectId: lease.projectId,
            documentId: lease.documentId,
            get session() {
              return session;
            },
            subscribeSession(listener: (session: DocumentSession) => void) {
              listeners.add(listener);
              return () => listeners.delete(listener);
            },
            release() {
              if (released) return;
              released = true;
              stopObserving();
              listeners.clear();
              registry.release(ownerId);
            },
          });
        } catch (error) {
          registry.release(ownerId);
          throw error;
        }
      },
    });
  }
}
