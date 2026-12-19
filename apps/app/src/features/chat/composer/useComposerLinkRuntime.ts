import { linkTargetHref, parseLinkRef, resolveDocumentHref } from "@meridian/contracts";
import type { Editor } from "@tiptap/core";
import { useEffect, useState } from "react";
import { createLinkSettlements, useOptionalLinkSettlements } from "@/client/link-settlements";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";
import type { InternalLinkNavigator } from "@/core/editor/links";
import { getLinkAnswerCache, getLinkSurface } from "@/core/editor/links/editor";
import { createProjectLinkResolver } from "@/features/links/project-link-resolver";
import { useLinkableDocuments } from "@/features/links/useLinkableDocuments";
import { useReferenceDragStart } from "@/features/project/context/entry-drag/reference-source";
import { useOptionalOpenProjectFolder } from "@/features/project/side/document-slot";

export type OpenComposerReference = (reference: { documentId: string; uri: string }) => void;

/**
 * Wires `LinkSurfaceExtension` in a composer to the shared project link resolver,
 * document/folder navigation, and drag-out source.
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
  const accountSettlements = useOptionalLinkSettlements();
  const [ownedSettlements] = useState(createLinkSettlements);
  const settlements = accountSettlements ?? ownedSettlements;

  const effectiveProjectId = catalog?.projectId ?? projectId ?? null;
  const effectiveWorkId = catalog?.workId ?? null;
  const effectiveRootThreadId = catalog?.rootThreadId ?? null;
  const effectiveChatId = chatId ?? catalog?.chatThreadId ?? null;

  const index = useLinkableDocuments({
    projectId: effectiveProjectId,
    workId: effectiveWorkId,
    rootThreadId: effectiveRootThreadId,
    chatThreadId: effectiveChatId,
  });

  useEffect(() => {
    const resolution = getLinkAnswerCache(editor);
    if (!resolution || !effectiveProjectId) return;
    const unregister = resolution.registerResolver(
      createProjectLinkResolver(
        {
          projectId: effectiveProjectId,
          workId: effectiveWorkId,
          rootThreadId: effectiveRootThreadId,
          chatThreadId: effectiveChatId,
          baseUri: "/",
        },
        index,
        settlements,
      ),
      { baseUri: "/", projectId: effectiveProjectId },
    );
    return () => queueMicrotask(unregister);
  }, [
    editor,
    effectiveProjectId,
    effectiveWorkId,
    effectiveRootThreadId,
    effectiveChatId,
    index,
    settlements,
  ]);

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
        const resolved = resolveDocumentHref(href, "/");
        onOpenReference()?.({
          documentId: parsedRef.documentId,
          uri: resolved?.uri ?? href,
        });
        return;
      }
      const answer = getLinkAnswerCache(editor)?.read({ ref, href: linkTargetHref(target) });
      if (answer?.state === "folder") {
        openFolder?.(answer.folder.folderId);
      } else if (answer?.state === "document") {
        onOpenReference()?.({
          documentId: answer.document.documentId,
          uri: answer.document.uri,
        });
      }
    };
    const unregisterNavigator = surface.registerNavigator(navigate);
    const unregisterDrag = startDrag
      ? surface.registerDragSource(({ entry, name, uri, event }) =>
          startDrag(event, {
            ref: entry,
            name,
            uri,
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
