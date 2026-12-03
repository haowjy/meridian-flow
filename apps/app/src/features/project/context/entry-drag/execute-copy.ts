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

function ownerFields(area: Pick<MoveArea, "owner" | "scheme">) {
  const { owner } = area;
  const scoped = area.scheme === "scratch";
  return {
    workId: scoped ? (owner.workId ?? null) : null,
    rootThreadId: scoped ? (owner.rootThreadId ?? null) : null,
    ...(owner.chatThreadId ? { chatRef: owner.chatRef ?? null } : {}),
  };
}

function copyRequest(copy: ReadyCopy) {
  const { area, into, scheme } = copy;
  const { workId, rootThreadId } = ownerFields(area);
  const folder = into === area.tree.root.entryId ? null : area.tree.entry(into);
  const destination: ContextDestinationParent | undefined =
    into !== area.tree.root.entryId
      ? { kind: "folder", folderId: into }
      : area.mountAlias
        ? undefined
        : {
            kind: "root",
            scheme,
            owner: { workId, ...(scheme === "scratch" ? { rootThreadId } : {}) },
          };
  return {
    sources: copy.copies.map((row) => ({
      scheme: row.place.scheme,
      ...(row.place.mountAlias ? { mountAlias: row.place.mountAlias } : {}),
      path: withoutLeadingSlash(row.place.path),
      expected: { kind: row.entry.kind, nodeId: row.entry.id },
      ...ownerFields(row.place),
      view: row.view,
      copyId: crypto.randomUUID(),
    })),
    destinationScheme: copy.scheme,
    destinationFolderPath: folder
      ? withoutLeadingSlash(folder.path)
      : withoutLeadingSlash(copy.intoPath ?? ""),
    ...(area.mountAlias ? { destinationMountAlias: area.mountAlias } : {}),
    destinationWorkId: workId,
    destinationRootThreadId: rootThreadId,
    ...(destination ? { destinationParent: destination } : {}),
    ...(copy.area.view?.kind === "draft" ? { destinationView: copy.area.view } : {}),
    ...(copy.position ? { position: copy.position } : {}),
  } satisfies CopyBody["request"];
}

export function useCopyEntries(projectId: string) {
  const registry = useDocumentSessionRegistry();
  const driver = useCommandDriver();
  return useCallback(
    async (copy: ReadyCopy, selection: EntrySelection | null) => {
      if (!driver) return false;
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
      const record = await submitCommand(driver, { kind: COPY_KIND, lanes: [], body });
      if (!record) return;
      revealPlaced(copy.into, copies, selection);
      const answer = await driver.whenSettled(record.id);
      const copied = answer?.state === "done" && copyLeftOut(answer).length === 0;
      if (!copied) leaveSelections(copies);
      return copied;
    },
    [driver, projectId, registry],
  );
}
