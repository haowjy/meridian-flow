import type { Settlement } from "@meridian/contracts/commands";
import { isWorkScopedScheme } from "@meridian/contracts/context-uri";
import type {
  ContextDestinationParent,
  CopyContextEntriesRequest,
} from "@meridian/contracts/protocol";
import type { ProjectId } from "@meridian/contracts/runtime";
import { copyContextEntries } from "@/client/api/projects-api";
import type { DocumentSessionRegistryPort } from "@/core/editor/document-session-registry";
import type { EntryRef } from "./entry";
import { type MoveArea, type ReadyCopy, within } from "./move-plan";

const withoutLeadingSlash = (path: string) => path.replace(/^\/+/, "");

function destinationOf(copy: ReadyCopy): ContextDestinationParent {
  const { area, into, scheme } = copy;
  if (into !== area.tree.root.entryId) return { kind: "folder", folderId: into };
  return {
    kind: "root",
    scheme,
    owner: isWorkScopedScheme(scheme)
      ? { workId: area.owner.workId ?? null, rootThreadId: area.owner.rootThreadId ?? null }
      : { workId: null },
  };
}

function ownerFields(area: Pick<MoveArea, "owner" | "scheme">) {
  const { owner } = area;
  const scoped = isWorkScopedScheme(area.scheme);
  return {
    workId: scoped ? (owner.workId ?? null) : null,
    rootThreadId: scoped ? (owner.rootThreadId ?? null) : null,
    ...(owner.chatThreadId ? { chatRef: owner.chatRef ?? null } : {}),
  };
}

export function copyRows(
  projectId: string,
  copy: ReadyCopy,
  registry: Pick<DocumentSessionRegistryPort, "whenSentAcknowledged"> | null,
): { copies: readonly EntryRef[]; answered: Promise<readonly Settlement[]> } {
  const minted = copy.copies.map((row) => ({ row, copyId: crypto.randomUUID() }));
  const destination = destinationOf(copy);
  const folder = copy.into === copy.area.tree.root.entryId ? null : copy.area.tree.entry(copy.into);
  const body: CopyContextEntriesRequest = {
    operationId: crypto.randomUUID(),
    sources: minted.map(({ row, copyId }) => ({
      scheme: row.place.scheme,
      path: withoutLeadingSlash(row.place.path),
      expected: { kind: row.entry.kind, nodeId: row.entry.id },
      ...ownerFields(row.place),
      view: row.view,
      copyId,
    })),
    destinationScheme: copy.scheme,
    destinationFolderPath: folder ? withoutLeadingSlash(folder.path) : "",
    destinationWorkId: isWorkScopedScheme(copy.scheme) ? (copy.area.owner.workId ?? null) : null,
    destinationRootThreadId: isWorkScopedScheme(copy.scheme)
      ? (copy.area.owner.rootThreadId ?? null)
      : null,
    destinationParent: destination,
    ...(copy.area.view?.kind === "draft" ? { destinationView: copy.area.view } : {}),
    ...(copy.position ? { position: copy.position } : {}),
  };
  const send = async (): Promise<readonly Settlement[]> => {
    await registry?.whenSentAcknowledged(projectId as ProjectId, {
      includes: (room) =>
        copy.copies.some(({ entry, place, view }) => {
          if (room.kind === "fork" && (view.kind !== "draft" || view.draft !== room.draftId))
            return false;
          if (entry.kind === "file") return entry.id === room.documentId;
          const file = place.tree.findDocument(room.documentId);
          return file !== null && within(place, file.parentId, entry.id);
        }),
    });
    return (await copyContextEntries(projectId, body)).settled ?? [];
  };
  return {
    copies: minted.map(({ row, copyId }) => ({ kind: row.entry.kind, id: copyId })),
    answered: send(),
  };
}
