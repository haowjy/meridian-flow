import type { DocumentId } from "@meridian/contracts";
import { addressTitle } from "@meridian/contracts";
import { parseToolAddress, visibleMountedPath } from "@meridian/contracts/address";
import {
  classifyFiletype,
  type Filetype,
  type ProjectContextTreeScheme,
  type SourceOwnerHandle,
  sourceAddress,
  sourcePathOf,
} from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { readSpaceRole } from "../../shared/space-membership.js";
import { canViewChat } from "../../shared/space-visibility.js";
import type { ProjectWorkAuthorityResolver } from "../projects/index.js";
import {
  type ChatUploadRow,
  chatUploadUri,
  LIVE_TREE,
  presentListId,
  resolveSpaceMount,
  type TreeReader,
} from "../tree/index.js";
import type { ChatUploadsOwners } from "./chat-uploads-owners.js";
import type {
  DocumentLinkHistory,
  DocumentLinkResolver,
  ResolveDocumentLinkInput,
  ResolvedDocumentLink,
} from "./ports/document-link-resolver.js";

type Owner =
  | { kind: "project"; mountedSpaceId?: string }
  | { kind: "account" }
  | { kind: "work"; workId: string }
  | { kind: "lineage"; rootThreadId: string }
  | { kind: "chat"; chatId: string };
type Location = {
  owner: Owner;
  scheme: ProjectContextTreeScheme;
  path: string;
  authority: SourceOwnerHandle;
};

export function createDocumentLinkResolver({
  db,
  tree,
  workAuthorityResolver,
  history,
  lineages,
  chats,
  uploadAt,
}: {
  db: Database;
  tree: Pick<TreeReader, "resolveDocumentAddress">;
  lineages?: import("../tree/index.js").ScratchLineages;
  chats?: ChatUploadsOwners;
  uploadAt?: (input: {
    projectId: string;
    chatId: string;
    path: string;
  }) => Promise<ChatUploadRow | undefined>;
  history?: DocumentLinkHistory;
  workAuthorityResolver: ProjectWorkAuthorityResolver;
}): DocumentLinkResolver {
  async function location(input: ResolveDocumentLinkInput, uri: string): Promise<Location | null> {
    const address = parseToolAddress(uri);
    if (address?.mount.kind === "mount") {
      if (!address.path || !visibleMountedPath(address.path)) return null;
      const mount = await resolveSpaceMount(db, input.projectId, input.userId, address.mount.alias);
      return mount
        ? {
            owner: { kind: "project", mountedSpaceId: mount.targetSpaceId },
            scheme: "space",
            path: address.path,
            authority: mount.authority,
          }
        : null;
    }
    const source = address && sourcePathOf(address);
    if (!address || !source?.path) return null;
    const { scheme, path } = source;
    const { mount } = address;
    let scope: Owner | null;
    let authority: SourceOwnerHandle = { kind: "contextual" };
    if (mount.kind === "home") scope = { kind: "account" };
    else if (mount.kind === "space") scope = { kind: "project" };
    else if (mount.kind === "uploads") {
      const chatId = mount.chatRef
        ? (await chats?.byRef(input.projectId, mount.chatRef))?.chatId
        : input.chatId;
      scope = chatId ? { kind: "chat", chatId } : null;
    } else if (mount.owner?.kind === "work") {
      const work = await workAuthorityResolver.byHandle(input.projectId, mount.owner.workHandle);
      scope = work ? { kind: "work", workId: work.workId } : null;
      if (work?.workHandle) authority = work;
    } else if (mount.owner?.kind === "chat" || input.rootThreadId) {
      const lineage =
        mount.owner?.kind === "chat"
          ? await lineages?.rootForThreadRef(input.projectId, mount.owner.chatRef)
          : await lineages?.byId(input.projectId, input.rootThreadId as string);
      scope = lineage ? { kind: "lineage", rootThreadId: lineage.rootThreadId } : null;
      if (lineage) authority = { kind: "lineage", rootThreadRef: lineage.rootThreadRef };
    } else {
      const work = input.workId
        ? await workAuthorityResolver.byId(input.projectId, input.workId)
        : await workAuthorityResolver.noWork(input.projectId);
      scope = work ? { kind: "work", workId: work.workId } : null;
      if (work?.workHandle) authority = work;
    }
    return scope ? { owner: scope, scheme, path, authority } : null;
  }
  async function atUri(
    input: ResolveDocumentLinkInput,
    uri: string,
    allowHistory: boolean,
  ): Promise<ResolvedDocumentLink | null> {
    const address = await location(input, uri);
    if (!address) return null;
    if (address.owner.kind === "chat") {
      const [row, role] = await Promise.all([
        uploadAt?.({
          projectId: input.projectId,
          chatId: address.owner.chatId,
          path: address.path,
        }),
        readSpaceRole(db, input.projectId, input.userId),
      ]);
      if (
        !row ||
        row.hidden ||
        row.contentPurgedAt ||
        row.projectDeletedAt ||
        !canViewChat({ role, userId: input.userId }, row)
      )
        return null;
      const canonical = chatUploadUri(row.chatRef, row.path);
      return {
        documentId: row.documentId,
        title: addressTitle(canonical) ?? row.path,
        scheme: "uploads",
        chatThreadId: row.chatId,
        uri: canonical,
        path: row.path,
        workId: null,
      };
    }
    const listId = await presentListId(db, {
      scheme: address.scheme,
      workId: address.owner.kind === "work" ? address.owner.workId : null,
      rootThreadId: address.owner.kind === "lineage" ? address.owner.rootThreadId : null,
      owner:
        address.owner.kind === "account"
          ? { kind: "account", userId: input.userId }
          : {
              kind: "project",
              projectId:
                address.owner.kind === "project"
                  ? (address.owner.mountedSpaceId ?? input.projectId)
                  : input.projectId,
            },
    });
    if (!listId) return null;
    const found = await tree.resolveDocumentAddress(LIVE_TREE, {
      listId,
      path: address.path,
    });
    if (
      found.kind === "found" &&
      found.node.kind === "document" &&
      (address.owner.kind !== "project" ||
        !address.owner.mountedSpaceId ||
        visibleMountedPath(found.node.document.path))
    ) {
      return resolvedLink(address, found.node.document);
    }
    const previous =
      allowHistory && !(address.owner.kind === "project" && address.owner.mountedSpaceId)
        ? await history?.previous(input, { sourceId: listId, path: address.path })
        : null;
    return previous ? atUri(input, previous, false) : null;
  }
  return {
    async resolve(input) {
      return atUri(input, input.uri, input.previousLocations === true);
    },
  };
}

function resolvedLink(
  source: Location,
  file: { id: DocumentId; path: string; fileType: string },
): ResolvedDocumentLink {
  const uri = sourceAddress(source.scheme, file.path, source.authority).normalized;
  return {
    documentId: file.id,
    title: addressTitle(uri) ?? file.path.slice(file.path.lastIndexOf("/") + 1),
    scheme: source.scheme,
    path: file.path,
    uri,
    ...(classifyFiletype(file.fileType).kind !== "unknown"
      ? { filetype: file.fileType as Filetype }
      : {}),
    ...(source.owner.kind === "lineage" ? { rootThreadId: source.owner.rootThreadId } : {}),
    workId: source.owner.kind === "work" ? source.owner.workId : null,
  };
}
