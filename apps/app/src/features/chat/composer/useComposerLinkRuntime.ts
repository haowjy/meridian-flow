import { linkTargetHref, parseLinkRef, resolveDocumentHref } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import { type ResolvedDocumentLink, sourcePathOf } from "@meridian/contracts/protocol";
import type { Editor } from "@tiptap/core";
import { useEffect } from "react";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";
import {
  getLinkAnswerCache,
  getLinkSurface,
  type InternalLinkNavigator,
  type InternalLinkResolver,
} from "@/core/editor/links";
import { useReferenceDragStart } from "@/features/project/context/entry-drag/reference-source";
import { useOptionalOpenProjectFolder } from "@/features/project/side/SideView";
import { isUploadUri, uploadNameFromUri } from "../attachments";

export type OpenComposerReference = (reference: { documentId: string; uri: string }) => void;

function catalogSourcesReady(catalog: ReferenceBrowserCatalog): boolean {
  const context = catalog.openContext();
  if (!context || context.warmSources.length === 0) return false;
  return context.warmSources.every((source) => catalog.port.status(source) === "ready");
}

function resolvedDocument(documentId: string, uri: string, title: string): ResolvedDocumentLink {
  const parsed = parseToolAddress(uri);
  const source = parsed ? sourcePathOf(parsed) : null;
  return {
    documentId,
    title,
    scheme: source?.scheme ?? "space",
    path: source?.path ?? parsed?.path ?? "",
    uri,
    workId: null,
  };
}

function createComposerLinkResolver(catalog: ReferenceBrowserCatalog | null): InternalLinkResolver {
  return {
    local(question) {
      const href = linkTargetHref(question.target);
      const parsedRef = parseLinkRef(question.ref);
      const resolved = resolveDocumentHref(href, null);
      if (parsedRef?.kind === "doc") {
        const row = catalog?.resolveReference({ kind: "file", id: parsedRef.documentId });
        if (row?.kind === "file") {
          return {
            kind: "answered",
            answer: {
              state: "document",
              document: resolvedDocument(
                parsedRef.documentId,
                row.action.reference.uri,
                row.action.reference.label,
              ),
            },
          };
        }
        if (resolved && isUploadUri(resolved.uri)) {
          return {
            kind: "answered",
            answer: {
              state: "document",
              document: resolvedDocument(
                parsedRef.documentId,
                resolved.uri,
                uploadNameFromUri(resolved.uri, parsedRef.documentId),
              ),
            },
          };
        }
        if (catalog && catalogSourcesReady(catalog)) {
          return { kind: "answered", answer: { state: "gone", document: null } };
        }
        return { kind: "unasked" };
      }
      if (parsedRef?.kind === "folder") {
        const row = catalog?.resolveReference({ kind: "folder", id: parsedRef.folderId });
        if (row?.kind === "folder-mention") {
          return {
            kind: "answered",
            answer: {
              state: "folder",
              document: null,
              folder: {
                folderId: parsedRef.folderId,
                title: row.action.reference.label,
                uri: row.action.reference.uri,
              },
            },
          };
        }
        if (catalog && catalogSourcesReady(catalog)) {
          return { kind: "answered", answer: { state: "gone", document: null } };
        }
        return { kind: "unasked" };
      }
      return { kind: "unasked" };
    },
    remote: async (questions) => questions.map(() => null),
  };
}

/**
 * Wires `LinkSurfaceExtension` in a composer to the live reference catalog,
 * document/folder navigation, and drag-out source.
 */
export function useComposerLinkRuntime({
  editor,
  catalog,
  projectId,
  onOpenReference,
}: {
  editor: Editor | null;
  catalog: ReferenceBrowserCatalog | null;
  projectId: string | null;
  onOpenReference: () => OpenComposerReference | undefined;
}) {
  const openFolder = useOptionalOpenProjectFolder();
  const startDrag = useReferenceDragStart();

  useEffect(() => {
    const resolution = getLinkAnswerCache(editor);
    if (!resolution) return;
    const effectiveProjectId = catalog?.projectId ?? projectId ?? null;
    let unregister = resolution.registerResolver(createComposerLinkResolver(catalog), {
      baseUri: null,
      projectId: effectiveProjectId,
    });
    const unsubscribe = catalog?.port.subscribe(() => {
      unregister();
      unregister = resolution.registerResolver(createComposerLinkResolver(catalog), {
        baseUri: null,
        projectId: effectiveProjectId,
      });
    });
    return () => {
      unsubscribe?.();
      unregister();
    };
  }, [editor, catalog, projectId]);

  useEffect(() => {
    const surface = getLinkSurface(editor);
    if (!surface) return;
    const navigate: InternalLinkNavigator = ({ target, ref }) => {
      const parsedRef = parseLinkRef(ref);
      if (parsedRef?.kind === "folder") {
        openFolder?.(parsedRef.folderId);
        return;
      }
      if (parsedRef?.kind === "doc") {
        const href = linkTargetHref(target);
        const resolved = resolveDocumentHref(href, null);
        onOpenReference()?.({
          documentId: parsedRef.documentId,
          uri: resolved?.uri ?? href,
        });
      }
    };
    const unregisterNavigator = surface.registerNavigator(navigate);
    const unregisterDrag = startDrag
      ? surface.registerDragSource(({ entry, name, event }) =>
          startDrag(event, { ref: entry, name }),
        )
      : () => {};
    return () => {
      unregisterNavigator();
      unregisterDrag();
    };
  }, [editor, openFolder, startDrag, onOpenReference]);
}
