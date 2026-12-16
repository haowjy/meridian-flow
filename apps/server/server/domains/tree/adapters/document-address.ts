import { type DocumentId, isAheadFilename } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import { isOwnedSource, sourcePathOf } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { documentPreviousLocations, projects, threads, works } from "@meridian/database/schema";
import { and, eq, isNull } from "drizzle-orm";
import {
  currentDrizzleDb,
  type DrizzleDb,
  runInRootDrizzleReadSnapshot,
} from "../../../shared/drizzle-transaction.js";
import { memberRoleSql, spaceAccessFor } from "../../../shared/space-membership.js";
import { canViewChat, canViewWork } from "../../../shared/space-visibility.js";
import type { DocumentAddressStore } from "../ports/document-address.js";
import type { AheadHolder } from "../ports/link-ahead-registry.js";
import type { TreeOwner } from "../ports/tree-list-store.js";
import { sameOwner } from "../source-owner.js";
import {
  type DocumentAddress,
  type DocumentCoordinates,
  loadDocumentAddresses,
  presentListId,
} from "../tree-addresses.js";
import { createTreeReader, LIVE_TREE } from "../tree-view.js";
import { loadChatUploadRows } from "./chat-upload-rows.js";

export { loadDocumentAddresses, loadFolderAddresses } from "../tree-addresses.js";

type CoordinateKey = Pick<
  DocumentCoordinates,
  "owner" | "scheme" | "workId" | "rootThreadId" | "chatThreadId" | "path"
>;

export const sameCoordinates = (a: CoordinateKey, b: CoordinateKey) =>
  sameOwner(a.owner, b.owner) &&
  a.scheme === b.scheme &&
  a.workId === b.workId &&
  a.rootThreadId === b.rootThreadId &&
  a.chatThreadId === b.chatThreadId &&
  a.path === b.path;

export async function currentDocumentAddress(
  db: Database,
  documentId: DocumentId,
): Promise<DocumentAddress | null> {
  const [address] = await loadDocumentAddresses(db, { ids: [documentId] });
  return address && !address.deleted ? address : null;
}

export async function documentAt(
  db: Database,
  at: DocumentCoordinates,
): Promise<DocumentId | null> {
  if (at.scheme === "uploads" && at.chatThreadId && at.owner.kind === "project") {
    const [row] = await loadChatUploadRows(db, {
      projectId: at.owner.projectId,
      chatId: at.chatThreadId,
      path: at.path,
    });
    return row && !row.hidden && !row.contentPurgedAt ? row.documentId : null;
  }
  const sourceId = await presentListId(db, {
    scheme: at.scheme,
    workId: at.workId,
    rootThreadId: at.rootThreadId,
    chatThreadId: at.chatThreadId,
    owner: at.owner,
  });
  if (!sourceId) return null;
  const filename = at.path.slice(at.path.lastIndexOf("/") + 1);
  const rows = await loadDocumentAddresses(db, { sourceId, filename });
  return rows.find((row) => !row.deleted && row.path === at.path)?.documentId ?? null;
}

export class UnresolvableAddressError extends RangeError {
  constructor(
    readonly address: string,
    message: string,
  ) {
    super(message);
    this.name = "UnresolvableAddressError";
  }
}

export async function resolveCanonicalAddress(
  db: DrizzleDb,
  input: AheadHolder & { address: string },
): Promise<DocumentCoordinates> {
  return resolveAddressCoordinates(db, input, "document");
}

export async function resolveCanonicalPath(
  db: DrizzleDb,
  input: AheadHolder & { address: string },
): Promise<DocumentCoordinates> {
  return resolveAddressCoordinates(db, input, "folder");
}

async function resolveAddressCoordinates(
  db: DrizzleDb,
  input: AheadHolder & { address: string },
  kind: "document" | "folder",
): Promise<DocumentCoordinates> {
  const parsed = parseToolAddress(input.address);
  const source = parsed && sourcePathOf(parsed);
  if (!source || parsed?.normalized !== input.address) {
    throw new UnresolvableAddressError(input.address, `Address is not canonical: ${input.address}`);
  }
  const { scheme, path } = source;
  const { mount } = parsed;
  if (kind === "document" && !isAheadFilename(path.split("/").at(-1) ?? "")) {
    throw new UnresolvableAddressError(
      input.address,
      `Address needs a canonical document name: ${input.address}`,
    );
  }
  if ((mount.kind === "scratch" && !mount.owner) || (mount.kind === "uploads" && !mount.chatRef)) {
    throw new UnresolvableAddressError(
      input.address,
      `Address needs a Work authority: ${input.address}`,
    );
  }
  const tx = currentDrizzleDb(db);
  if ("holderUserId" in input) {
    if (scheme !== "home")
      throw new UnresolvableAddressError(
        input.address,
        `A home document read in no project names only the home folder: ${input.address}`,
      );
    return {
      owner: { kind: "account", userId: input.holderUserId },
      userId: input.holderUserId,
      scheme,
      workId: null,
      rootThreadId: null,
      chatThreadId: null,
      path,
    };
  }
  const [holder] = await tx
    .select({ userId: projects.userId })
    .from(projects)
    .where(and(eq(projects.id, input.holderProjectId), isNull(projects.deletedAt)));
  if (!holder)
    throw new UnresolvableAddressError(
      input.address,
      `Holder project ${input.holderProjectId} does not exist`,
    );
  const accountId = holder.userId;
  const owner: TreeOwner =
    scheme === "home"
      ? { kind: "account", userId: accountId }
      : { kind: "project", projectId: input.holderProjectId };

  let workId: string | null = null;
  let rootThreadId: string | null = null;
  let chatThreadId: string | null = null;
  if (mount.kind === "scratch" && mount.owner?.kind === "chat") {
    const [root] = await tx
      .select({ id: threads.rootThreadId })
      .from(threads)
      .where(
        and(
          eq(threads.projectId, input.holderProjectId),
          eq(threads.ref, mount.owner.chatRef),
          eq(threads.kind, "primary"),
        ),
      );
    if (!root)
      throw new UnresolvableAddressError(
        input.address,
        `Chat ${mount.owner.chatRef} does not exist`,
      );
    rootThreadId = root.id;
  } else if (mount.kind === "uploads" && mount.chatRef) {
    const [chat] = await tx
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          eq(threads.projectId, input.holderProjectId),
          eq(threads.ref, mount.chatRef),
          eq(threads.kind, "primary"),
        ),
      );
    if (!chat) {
      throw new UnresolvableAddressError(input.address, `Chat ${mount.chatRef} does not exist`);
    }
    chatThreadId = chat.id;
  } else if (mount.kind === "scratch" && mount.owner?.kind === "work") {
    const [work] = await tx
      .select({ id: works.id })
      .from(works)
      .where(
        and(eq(works.projectId, input.holderProjectId), eq(works.handle, mount.owner.workHandle)),
      );
    if (!work) {
      throw new UnresolvableAddressError(
        input.address,
        `Work ${mount.owner.workHandle} does not exist`,
      );
    }
    workId = work.id;
  }
  return {
    owner,
    userId: accountId,
    scheme,
    workId,
    rootThreadId,
    chatThreadId,
    path,
  };
}

export function createDrizzleDocumentAddressStore(db: Database): DocumentAddressStore {
  return {
    async candidate(input) {
      return runInRootDrizzleReadSnapshot(db, async () => {
        const tx = currentDrizzleDb(db);
        const [project] = await tx
          .select({ id: projects.id, role: memberRoleSql(projects.id, input.userId) })
          .from(projects)
          .where(and(eq(projects.id, input.projectId), spaceAccessFor(input.userId)))
          .limit(1);
        if (!project) return null;
        if (input.rootThreadId && (input.workId || input.scheme !== "scratch")) return null;
        if (
          input.chatThreadId &&
          (input.workId || input.rootThreadId || input.scheme !== "uploads")
        )
          return null;
        if (input.workId && !canViewWork(project.role)) return null;
        if (input.scheme === "uploads") {
          if (!input.chatThreadId) return null;
          const [row] = await loadChatUploadRows(db, {
            projectId: input.projectId,
            chatId: input.chatThreadId,
            path: input.path,
          });
          return row &&
            canViewChat({ role: project.role, userId: input.userId }, row) &&
            !row.hidden &&
            !row.contentPurgedAt
            ? { kind: "current", documentId: row.documentId }
            : null;
        }
        if (!isOwnedSource(input.scheme) && input.workId !== null) return null;
        const sourceId = await presentListId(db, {
          scheme: input.scheme,
          workId: input.workId,
          rootThreadId: input.rootThreadId,
          chatThreadId: input.chatThreadId,
          owner:
            input.scheme === "home"
              ? { kind: "account", userId: input.userId }
              : { kind: "project", projectId: input.projectId },
        });
        if (!sourceId) return null;
        const tree = createTreeReader(db);
        const query = { listId: sourceId, path: input.path };
        const asDocument = await tree.resolveDocumentAddress(LIVE_TREE, query);
        const current =
          asDocument.kind === "found" ? asDocument : await tree.resolveAddress(LIVE_TREE, query);
        if (current.kind === "found")
          return current.node.kind === "document"
            ? { kind: "current", documentId: current.node.document.id }
            : null;
        const [previous] = await tx
          .select({ documentId: documentPreviousLocations.documentId })
          .from(documentPreviousLocations)
          .where(
            and(
              eq(documentPreviousLocations.listId, sourceId),
              eq(documentPreviousLocations.path, input.path),
            ),
          )
          .limit(1);
        return previous ? { kind: "alias", documentId: previous.documentId } : null;
      });
    },
  };
}
