import { isWorkScopedScheme } from "@meridian/contracts/context-uri";
import type { ContextDestinationParent } from "@meridian/contracts/protocol";
import type { ProjectId } from "@meridian/contracts/runtime";
import { useCallback } from "react";
import { useDocumentSessionRegistry } from "@/client/account/account-context";
import { useCommandDriver } from "@/client/commands/driver-context";
import { submitCommand } from "@/client/commands/submit";
import { COPY_KIND, type CopyBody, copyLeftOut } from "@/client/query/copy-commands";
import { revealPlaced } from "../tree-reveal";
import type { MoveArea, ReadyCopy } from "./move-plan";
import { type EntrySelection, leaveSelections } from "./selection";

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

function copyRequest(copy: ReadyCopy) {
  const destination = destinationOf(copy);
  const folder = copy.into === copy.area.tree.root.entryId ? null : copy.area.tree.entry(copy.into);
  return {
    sources: copy.copies.map((row) => ({
      scheme: row.place.scheme,
      path: withoutLeadingSlash(row.place.path),
      expected: { kind: row.entry.kind, nodeId: row.entry.id },
      ...ownerFields(row.place),
      view: row.view,
      copyId: crypto.randomUUID(),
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
  } satisfies CopyBody["request"];
}

export function useCopyEntries(projectId: string) {
  const registry = useDocumentSessionRegistry();
  const driver = useCommandDriver();
  return useCallback(
    (copy: ReadyCopy, selection: EntrySelection | null) => {
      if (!driver) return;
      const request = copyRequest(copy);
      const copies = request.sources.map(({ expected, copyId }) => ({
        kind: expected.kind,
        id: copyId,
      }));
      const folder = copy.copies.some(({ entry }) => entry.kind === "folder");
      const rooms = registry.unacknowledgedRooms(
        projectId as ProjectId,
        (room) =>
          folder ||
          copy.copies.some(
            ({ entry, view }) =>
              entry.id === room.documentId &&
              (room.kind === "live" || (view.kind === "draft" && view.draft === room.draftId)),
          ),
      );
      const body: CopyBody = {
        projectId,
        parentId: copy.into,
        rootId: copy.area.tree.root.entryId,
        names: copy.copies.map(({ name }) => name),
        rooms,
        request,
      };
      void submitCommand(driver, { kind: COPY_KIND, lanes: [], body }).then(async (record) => {
        if (!record) return;
        revealPlaced(copy.into, copies, selection);
        const answer = await driver.whenSettled(record.id);
        if (answer?.state !== "done" || copyLeftOut(answer).length) leaveSelections(copies);
      });
    },
    [driver, projectId, registry],
  );
}
