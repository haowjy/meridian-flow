import { draftItemKey, resolveStoredLinkAddress } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type { Filetype, ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import {
  type DocumentAnswer as DocumentEntry,
  goneLinkDocumentId,
  type LinkAnswerCache,
  type LinkFollowOutcome,
  type LinkTarget,
  linkFolderId,
  linkTargetHref,
} from "@/core/editor/links";

export const CHECKING_DELAY_MS = 250;

export type LinkDocumentRef = {
  documentId: string;
  focus?: true;
  background?: true;
  opener?: string;
  spacePath?: string;
  title?: string;
  filetype?: Filetype;
  file?: { fileType: string; mimeType: string | null };
  crossSpace?: { alias: string; path: string } | { projectId: string; path: string };
  review?: {
    draftId: string;
    itemKey: string;
    contextLocation: { scheme: ProjectContextTreeScheme; path: string };
    documentName: string;
    filetype?: Filetype;
  };
};

export type LinkDestination = (document: LinkDocumentRef) => Promise<unknown>;

export type FollowPolicy = {
  open?: LinkDestination;
  missing?: () => void;
  background?: true;
};

export type FollowReporter = {
  report(outcome: LinkFollowOutcome): void;
  clear(): void;
};

export async function followProjectLink({
  target,
  ref = null,
  resolution,
  open,
  openFolder,
  reporter,
  signal,
  scopeReady,
}: {
  target: LinkTarget;
  ref?: string | null;
  resolution: LinkAnswerCache;
  open: LinkDestination;
  openFolder?: (folderId: string) => void;
  reporter: FollowReporter;
  signal: AbortSignal;
  scopeReady?: Promise<void>;
}): Promise<void> {
  if (signal.aborted) return;
  const link = { ref, href: linkTargetHref(target) };
  const outcome = (state: LinkFollowOutcome["state"]): LinkFollowOutcome => ({
    state,
    target,
    address: resolveStoredLinkAddress(link, resolution.baseUri)?.uri ?? null,
  });

  let settled = false;
  const checking = setTimeout(() => {
    if (!settled && !signal.aborted) reporter.report(outcome("checking"));
  }, CHECKING_DELAY_MS);
  const settle = () => {
    settled = true;
    clearTimeout(checking);
  };

  if (scopeReady) await scopeReady;
  if (signal.aborted) return settle();

  const known = resolution.read(link);
  const knownFolderId = linkFolderId(known, link);
  if (knownFolderId) {
    settle();
    reporter.clear();
    openFolder?.(knownFolderId);
    return;
  }
  if (known?.state === "uploading" || known?.state === "abandoned") {
    settle();
    reporter.clear();
    return;
  }
  if (known?.state === "gone") {
    settle();
    reporter.clear();
    const documentId = goneLinkDocumentId(known, link);
    if (documentId) await open({ documentId });
    return;
  }
  if (known?.state === "document") {
    settle();
    reporter.clear();
    await open(documentRef(known));
    return;
  }

  const entry = await resolution.resolve(link);
  settle();
  if (signal.aborted) return;

  if (entry?.state === "uploading" || entry?.state === "abandoned") {
    reporter.clear();
    return;
  }
  if (entry?.state === "gone") {
    reporter.clear();
    const documentId = goneLinkDocumentId(entry, link);
    if (documentId) await open({ documentId });
    return;
  }
  if (entry?.state === "document") {
    reporter.clear();
    await open(documentRef(entry));
    return;
  }
  if (entry?.state === "folder") {
    reporter.clear();
    openFolder?.(entry.folder.folderId);
    return;
  }
  if (entry?.state !== "missing") {
    reporter.report(outcome("failed"));
    return;
  }
  reporter.report(outcome("missing"));
}

function documentRef(found: DocumentEntry): LinkDocumentRef {
  const { document, draft } = found;
  if (!draft) {
    const { documentId, path, title, filetype, file } = document;
    const meta = {
      ...(title ? { title } : {}),
      ...(filetype ? { filetype } : {}),
      ...(file ? { file: { fileType: file.fileType, mimeType: file.mimeType } } : {}),
    };
    if (document.unmounted)
      return { documentId, crossSpace: { projectId: document.unmounted.id, path }, ...meta };
    const address = parseToolAddress(document.uri);
    return address?.mount.kind === "mount"
      ? { documentId, crossSpace: { alias: address.mount.alias, path }, ...meta }
      : { documentId, ...(document.scheme === "space" ? { spacePath: path } : {}), ...meta };
  }
  return {
    documentId: document.documentId,
    review: {
      draftId: draft.draftId,
      itemKey: draftItemKey(draft.draftId, document.documentId),
      contextLocation: {
        scheme: document.scheme,
        path: document.path.startsWith("/") ? document.path : `/${document.path}`,
      },
      documentName: document.title,
      ...(document.filetype ? { filetype: document.filetype } : {}),
    },
  };
}
