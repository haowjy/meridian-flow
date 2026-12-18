import {
  type DocumentLinkAnswer,
  parseLinkRef,
  resolveStoredLink,
  resolveStoredLinkAddress,
  titleFromPath,
} from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type { ResolvedDocumentLink } from "@meridian/contracts/protocol";
import { isProjectContextTreeScheme, sourcePathOf } from "@meridian/contracts/protocol";
import { resolveDocumentLinks } from "@/client/api/document-links-api";
import type { LinkSettlements } from "@/client/link-settlements";
import {
  type DocumentAnswer,
  type InternalLinkResolver,
  indexedTrashedDocumentAt,
  type LinkAnswer,
  type LocalLinkAnswer,
  linkTargetHref,
} from "@/core/editor/links";
import { createProjectLinkCatalog } from "./project-link-catalog";
import type { LinkableDocument, LinkableDocumentIndex } from "./useLinkableDocuments";

export type LinkResolutionScope = {
  projectId: string;
  workId?: string | null;
  draftId?: string | null;
  rootThreadId?: string | null;
  chatThreadId?: string | null;
  baseUri: string | null;
  holderDocumentId?: string | null;
};

const GONE: Extract<LinkAnswer, { state: "gone" }> = Object.freeze({
  state: "gone",
  document: null,
});
const UPLOADING: Extract<LinkAnswer, { state: "uploading" }> = Object.freeze({
  state: "uploading",
  document: null,
});
const ABANDONED: Extract<LinkAnswer, { state: "abandoned" }> = Object.freeze({
  state: "abandoned",
  document: null,
});
const MISSING: LinkAnswer = Object.freeze({ state: "missing", document: null });
const UNASKED: LocalLinkAnswer = Object.freeze({ kind: "unasked" });

const answered = (answer: LinkAnswer): LocalLinkAnswer => ({ kind: "answered", answer });

export function createProjectLinkResolver(
  scope: LinkResolutionScope,
  index: LinkableDocumentIndex,
  settlements: LinkSettlements,
): InternalLinkResolver {
  const { projectId, workId, draftId, rootThreadId, chatThreadId, baseUri, holderDocumentId } =
    scope;
  const memo = settlements.forProject(projectId, index.resolutionEpoch, index.revision);
  const catalog = createProjectLinkCatalog(projectId, index, memo);
  const successorAnswers = new Map<string, DocumentAnswer>();
  const indexedAnswer = (documentId: string) => {
    const document = catalog.indexed(documentId);
    const answer = document ? documentAnswer(document) : null;
    return answer && draftId && document?.presence === "draft"
      ? { ...answer, draft: { draftId } }
      : answer;
  };
  return {
    index,
    local({ ref, target }) {
      if (target.kind === "external" || (target.kind === "relative" && !baseUri)) return UNASKED;
      const parsed = parseLinkRef(ref);
      // A draft-only placement can also be a draft surviving a Live deletion.
      if (
        draftId &&
        parsed?.kind === "doc" &&
        catalog.indexed(parsed.documentId)?.presence === "draft"
      )
        return { kind: "ask", provisional: null };
      if (draftId && parsed?.kind === "ahead") {
        const settled = memo.get(parsed.aheadId);
        const target = settled ? catalog.indexed(settled) : null;
        if (!target || target.presence === "draft") return { kind: "ask", provisional: null };
      }
      const link = { ref, href: linkTargetHref(target) };
      const address = resolveStoredLinkAddress(link, baseUri);
      const resolution = resolveStoredLink(link, address, catalog);
      let provisional: DocumentAnswer | null = null;
      if (resolution.kind !== "document" && parsed?.kind === "doc") {
        const successor = memo.successor(parsed.documentId);
        const answer = successor && successorAnswers.get(successor);
        if (answer) return answered(answer);
      }
      if (resolution.kind === "gone") return answered(GONE);
      if (resolution.kind === "folder") {
        const folder = catalog.indexedFolder(resolution.folder.folderId);
        return folder
          ? answered({
              state: "folder",
              document: null,
              folder: { folderId: folder.folderId, title: folder.title, uri: folder.uri },
            })
          : UNASKED;
      }
      if (resolution.kind === "address") {
        const document = address?.kind === "document" ? catalog.documentFor(address.uri) : null;
        const answer = document ? indexedAnswer(document.documentId) : null;
        if (answer) {
          if (answer.document.file?.sizeBytes === null) provisional = answer;
          else return answered(answer);
        } else if (index.complete && address?.kind === "document") {
          const trashedDocumentId = indexedTrashedDocumentAt(index, address.uri);
          if (trashedDocumentId) return answered({ ...GONE, trashedDocumentId });
        }
      }
      if (resolution.kind === "document") {
        const answer = indexedAnswer(resolution.document.documentId);
        const confirmed = resolution.settled || parsed?.kind === "doc";
        const sizeUnknown = answer?.document.file?.sizeBytes === null;
        if (answer && confirmed && !sizeUnknown) return answered(answer);
        provisional = answer;
      }
      return { kind: "ask", provisional };
    },

    async remote(questions) {
      const response = await resolveDocumentLinks(projectId, {
        ...(rootThreadId ? { rootThreadId } : workId ? { workId } : {}),
        ...(draftId === undefined ? {} : { draftId }),
        ...(chatThreadId ? { chatId: chatThreadId } : {}),
        baseUri,
        ...(holderDocumentId ? { holderDocumentId } : {}),
        links: questions.map(({ ref, target }) => ({ ref, href: linkTargetHref(target) })),
      });
      if (response.answers.length !== questions.length)
        throw new Error("link resolution answered out of shape");
      return response.answers.map((answer, at) => {
        if (!answer) return null;
        const question = questions[at];
        const ref = parseLinkRef(question?.ref);
        const settledOn = settlementOf(answer);
        if (ref?.kind === "ahead" && settledOn !== undefined && (!draftId || settledOn !== null))
          memo.learn(ref.aheadId, settledOn);
        const resolved = serverLinkAnswer(answer);
        if (ref?.kind === "doc") {
          if (resolved?.state === "document" && resolved.document.documentId !== ref.documentId) {
            memo.learnSuccessor(ref.documentId, resolved.document.documentId);
            successorAnswers.set(resolved.document.documentId, resolved);
          } else if (answer.state === "gone") memo.learnSuccessor(ref.documentId, null);
        }
        return resolved;
      });
    },
  };
}

export function serverLinkAnswer(answer: DocumentLinkAnswer): LinkAnswer | null {
  switch (answer.state) {
    case "document": {
      const { document } = answer;
      if (!isProjectContextTreeScheme(document.scheme)) return null;
      const { id, rootThreadId, chatThreadId, ...location } = document;
      return {
        state: "document",
        document: {
          ...location,
          scheme: document.scheme,
          documentId: id,
          ...(rootThreadId ? { rootThreadId } : {}),
          ...(chatThreadId ? { chatThreadId } : {}),
        },
        ...(answer.inDraft && answer.draft ? { draft: answer.draft } : {}),
      };
    }
    case "folder":
      return {
        state: "folder",
        document: null,
        folder: {
          folderId: answer.folder.id,
          title: answer.folder.name,
          uri: answer.folder.uri,
        },
      };
    case "gone":
      return answer.trashedDocumentId
        ? { ...GONE, trashedDocumentId: answer.trashedDocumentId }
        : GONE;
    case "uploading":
      return UPLOADING;
    case "abandoned":
      return ABANDONED;
    case "missing":
      return MISSING;
    case "unresolvable":
      return null;
  }
}

function settlementOf(answer: DocumentLinkAnswer): string | null | undefined {
  if (answer.state === "document") return answer.settled ? answer.document.id : undefined;
  if (answer.state === "gone") return answer.settled ? null : undefined;
  return undefined;
}

function documentAnswer(document: LinkableDocument): DocumentAnswer | null {
  const link = resolvedLink(document);
  return link ? { state: "document", document: link } : null;
}

function resolvedLink(document: LinkableDocument): ResolvedDocumentLink | null {
  const parsed = parseToolAddress(document.uri);
  const location = parsed && sourcePathOf(parsed);
  if (!location) return null;
  return {
    documentId: document.documentId,
    title: titleFromPath(location.path) ?? document.title,
    ...location,
    uri: document.uri,
    workId: document.workId,
    ...(document.rootThreadId ? { rootThreadId: document.rootThreadId } : {}),
    ...(document.filetype ? { filetype: document.filetype } : {}),
    ...(document.file ? { file: { ...document.file, sizeBytes: null } } : {}),
  };
}
