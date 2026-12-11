import { linkTargetHref, parseLinkRef, resolveDocumentHref } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import {
  classifyFiletype,
  filetypeForExtension,
  type ResolvedDocumentLink,
  sourcePathOf,
} from "@meridian/contracts/protocol";
import type { Editor } from "@tiptap/core";
import { useEffect } from "react";
import { resolveDocumentLinks } from "@/client/api/document-links-api";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";
import {
  getLinkAnswerCache,
  getLinkSurface,
  type InternalLinkNavigator,
  type InternalLinkResolver,
} from "@/core/editor/links";
import { serverLinkAnswer } from "@/features/links/project-link-resolver";
import { useReferenceDragStart } from "@/features/project/context/entry-drag/reference-source";
import { useOptionalOpenProjectFolder } from "@/features/project/side/SideView";

export type OpenComposerReference = (reference: { documentId: string; uri: string }) => void;

function needsFileSizeLookup(uri: string): boolean {
  const leaf = uri.split(/[?#]/)[0]?.split("/").filter(Boolean).at(-1) ?? "";
  const dot = leaf.lastIndexOf(".");
  if (dot <= 0) return false;
  const fileType = filetypeForExtension(leaf.slice(dot + 1));
  if (!fileType) return false;
  return classifyFiletype(fileType).kind === "binary" && fileType !== "image";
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

function createComposerLinkResolver(
  catalog: ReferenceBrowserCatalog | null,
  projectId: string | null,
  chatId: string | null,
): InternalLinkResolver {
  return {
    local(question) {
      const parsedRef = parseLinkRef(question.ref);
      if (parsedRef?.kind === "doc") {
        const row = catalog?.resolveReference({ kind: "file", id: parsedRef.documentId });
        if (row?.kind === "file") {
          const answer = {
            state: "document" as const,
            document: resolvedDocument(
              parsedRef.documentId,
              row.action.reference.uri,
              row.action.reference.label,
            ),
          };
          if (projectId && needsFileSizeLookup(row.action.reference.uri)) {
            return { kind: "ask", provisional: answer };
          }
          return { kind: "answered", answer };
        }
        return projectId ? { kind: "ask", provisional: null } : { kind: "unasked" };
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
        return projectId ? { kind: "ask", provisional: null } : { kind: "unasked" };
      }
      return { kind: "unasked" };
    },
    async remote(questions) {
      if (!projectId) return questions.map(() => null);
      const response = await resolveDocumentLinks(projectId, {
        ...(chatId ? { chatId } : {}),
        baseUri: null,
        links: questions.map(({ ref, target }) => ({ ref, href: linkTargetHref(target) })),
      });
      if (response.answers.length !== questions.length) {
        throw new Error("link resolution answered out of shape");
      }
      return response.answers.map((answer) => (answer ? serverLinkAnswer(answer) : null));
    },
  };
}

/**
 * Wires `LinkSurfaceExtension` in a composer to the live reference catalog,
 * server link resolution, document/folder navigation, and drag-out source.
 */
export function useComposerLinkRuntime({
  editor,
  catalog,
  projectId,
  chatId = null,
  onOpenReference,
}: {
  editor: Editor | null;
  catalog: ReferenceBrowserCatalog | null;
  projectId: string | null;
  chatId?: string | null;
  onOpenReference: () => OpenComposerReference | undefined;
}) {
  const openFolder = useOptionalOpenProjectFolder();
  const startDrag = useReferenceDragStart();

  useEffect(() => {
    const resolution = getLinkAnswerCache(editor);
    if (!resolution) return;
    const effectiveProjectId = catalog?.projectId ?? projectId ?? null;
    const register = () =>
      resolution.registerResolver(createComposerLinkResolver(catalog, effectiveProjectId, chatId), {
        baseUri: null,
        projectId: effectiveProjectId,
      });
    let unregister = register();
    const unsubscribe = catalog?.port.subscribe(() => {
      unregister();
      unregister = register();
    });
    return () => {
      unsubscribe?.();
      unregister();
    };
  }, [editor, catalog, projectId, chatId]);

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
          startDrag(event, {
            ref: entry,
            name,
            kind: entry.kind === "folder" ? "folder" : "document",
          }),
        )
      : () => {};
    return () => {
      unregisterNavigator();
      unregisterDrag();
    };
  }, [editor, openFolder, startDrag, onOpenReference]);
}
