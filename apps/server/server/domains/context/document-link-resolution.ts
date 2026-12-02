import type { DocumentId } from "@meridian/contracts";
import { addressTitle } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type { ContextSource, ContextSourceOwner } from "@meridian/contracts/protocol";
import {
  type ProjectContextTreeScheme,
  sourceAddress,
  sourcePathOf,
} from "@meridian/contracts/protocol";
import type { ProjectWorkAuthorityResolver } from "../projects/index.js";
import { LIVE_TREE, type TreeReader } from "../tree/index.js";
import type { ChatUploadsOwners } from "./chat-uploads-owners.js";
import type { ContextSources } from "./ports/context-sources.js";
import type {
  DocumentLinkHistory,
  DocumentLinkResolver,
  ResolveDocumentLinkInput,
  ResolvedDocumentLink,
} from "./ports/document-link-resolver.js";

type Owner = ContextSourceOwner;
type Location = { owner: Owner; scheme: ProjectContextTreeScheme; path: string };

export function createDocumentLinkResolver({
  sources,
  tree,
  workAuthorityResolver,
  history,
  lineages,
  chats,
}: {
  sources: ContextSources;
  tree: Pick<TreeReader, "resolveDocumentAddress">;
  lineages?: import("../tree/index.js").ScratchLineages;
  chats?: ChatUploadsOwners;
  history?: DocumentLinkHistory;
  workAuthorityResolver: ProjectWorkAuthorityResolver;
}): DocumentLinkResolver {
  async function currentOwner(input: ResolveDocumentLinkInput): Promise<Owner | null> {
    const work = input.workId
      ? await workAuthorityResolver.byId(input.projectId, input.workId)
      : await workAuthorityResolver.noWork(input.projectId);
    return work ? { kind: "work", workId: work.workId } : null;
  }
  async function location(input: ResolveDocumentLinkInput, uri: string): Promise<Location | null> {
    const address = parseToolAddress(uri);
    const source = address && sourcePathOf(address);
    if (!address || !source?.path) return null;
    const { scheme, path } = source;
    const { mount } = address;
    let scope: Owner | null;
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
    } else if (mount.owner?.kind === "chat" || input.rootThreadId) {
      const lineage =
        mount.owner?.kind === "chat"
          ? await lineages?.rootForThreadRef(input.projectId, mount.owner.chatRef)
          : await lineages?.byId(input.projectId, input.rootThreadId as string);
      scope = lineage ? { kind: "lineage", rootThreadId: lineage.rootThreadId } : null;
    } else scope = await currentOwner(input);
    return scope ? { owner: scope, scheme, path } : null;
  }
  async function atUri(
    input: ResolveDocumentLinkInput,
    uri: string,
    allowHistory: boolean,
  ): Promise<ResolvedDocumentLink | null> {
    const address = await location(input, uri);
    if (!address) return null;
    const candidates =
      address.owner.kind === "account"
        ? await sources.ofUser(input.userId)
        : await sources.ownedBy(input.projectId, address.owner);
    const source = candidates.find((candidate) => candidate.scheme === address.scheme);
    if (!source) return null;
    const found = await tree.resolveDocumentAddress(LIVE_TREE, {
      contextSourceId: source.id,
      path: address.path,
    });
    if (found.kind === "found" && found.node.kind === "document") {
      return resolvedLink(source, found.node.document);
    }
    const previous = allowHistory
      ? await history?.previous(input, { sourceId: source.id, path: address.path })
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
  source: ContextSource,
  file: { id: DocumentId; path: string },
): ResolvedDocumentLink {
  const uri = sourceAddress(source.scheme, file.path, source.authority).normalized;
  return {
    documentId: file.id,
    title: addressTitle(uri) ?? file.path.slice(file.path.lastIndexOf("/") + 1),
    scheme: source.scheme,
    path: file.path,
    uri,
    ...(source.owner.kind === "lineage" ? { rootThreadId: source.owner.rootThreadId } : {}),
    ...(source.owner.kind === "chat" ? { chatThreadId: source.owner.chatId } : {}),
    workId: source.owner.kind === "work" ? source.owner.workId : null,
  };
}
