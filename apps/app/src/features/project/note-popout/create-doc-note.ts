import { t } from "@lingui/core/macro";
import type { DraftId } from "@meridian/contracts";
import { proseName } from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useDocumentSessionRegistry } from "@/client/account/account-context";
import { documentTabKey } from "@/client/project-shell/main-tabs";
import {
  clearOptimisticNoteChapterLink,
  setOptimisticNoteChapterLink,
} from "@/client/query/useProjectNoteLinks";
import type { DocumentSessionRegistryPort } from "@/core/editor/document-session-registry";
import { documentReferenceNode } from "@/core/editor/extensions/at-reference/document-link-insertion";
import type { CreatableLinkScheme } from "@/core/editor/links";
import { roomContent, roomSchema } from "@/core/editor/room-content";
import type { TreeVersion } from "@/core/project-tree/tree-version";
import type { TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { armEditorFocus } from "@/features/editor/focus-on-open";
import { noteFolderOf } from "@/features/editor/surfaces/link/link-location";
import { useCreateLinkedDocument } from "@/features/links/use-create-linked-document";
import { useOpenInEditor } from "../context/open-project-document";
import { useOpenCreatedDocument } from "../review-launch";

export type DocNoteTarget = {
  documentId: string;
  /** What the writer sees, `.md` hidden. */
  title: string;
  path: string;
  uri: string;
  scheme?: CreatableLinkScheme;
};

function uniqueNoteName(tree: TreeView | null, folderPath: string, baseName: string): string {
  const folder = tree?.findFolder(folderPath);
  if (!folder || !tree) return baseName;
  const existing = new Set(
    tree
      .children(folder.entryId)
      .filter((entry): entry is TreeFile => entry.kind === "file")
      .map((entry) => entry.name.toLowerCase()),
  );
  const taken = (name: string) => existing.has(proseName(name).toLowerCase());
  if (!taken(baseName)) return baseName;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${baseName} ${n}`;
    if (!taken(candidate)) return candidate;
  }
  return baseName;
}

async function writeFirstDocNote(
  registry: Pick<DocumentSessionRegistryPort, "admit" | "get" | "retain" | "release">,
  projectId: string,
  noteDocumentId: string,
  target: Pick<DocNoteTarget, "documentId" | "title" | "uri">,
  draftId?: string | null,
): Promise<boolean> {
  const lease = registry.admit(
    projectId as ProjectId,
    noteDocumentId as DocumentId,
    draftId ? (draftId as DraftId) : undefined,
  );
  const owner = `first-note:${noteDocumentId}`;
  registry.retain(owner, [lease]);
  try {
    const session = await registry.get(lease);
    await session.whenLocalPersistenceSynced();
    if (roomContent(session.docs).textContent.trim().length > 0) return false;
    const schema = roomSchema();
    const refNode = documentReferenceNode(schema, {
      label: target.title,
      documentId: target.documentId,
      uri: target.uri,
    });
    if (!refNode) return false;
    const forParagraph = schema.nodes.paragraph.create({ id: crypto.randomUUID() }, [
      schema.text("For "),
      refNode,
    ]);
    const emptyParagraph = schema.nodes.paragraph.create({ id: crypto.randomUUID() });
    const doc = schema.nodes.doc.create(null, [forParagraph, emptyParagraph]);
    session.writeDocument(doc);
    return true;
  } finally {
    registry.release(owner);
  }
}

export function useCreateDocNote(projectId: string, version?: TreeVersion) {
  const registry = useDocumentSessionRegistry();
  const queryClient = useQueryClient();
  const { create, trees } = useCreateLinkedDocument(projectId, { version });
  const openInEditor = useOpenInEditor(projectId);
  const draftId = version?.view.draft ?? null;
  const openCreated = useOpenCreatedDocument(draftId ?? undefined);

  const createNoteForDoc = useCallback(
    (target: DocNoteTarget): { node: string; path: string } | null => {
      const scheme: CreatableLinkScheme = target.scheme ?? "space";
      const folderPath = noteFolderOf(target.path);
      const tree = trees[scheme].tree;
      const baseName = t`${target.title} note`;
      const name = uniqueNoteName(tree, folderPath, baseName);
      const made = create({
        scheme,
        folderPath,
        name,
      });
      if (!made) return null;

      if (scheme === "space") {
        setOptimisticNoteChapterLink(queryClient, projectId, made.node, target.documentId, draftId);
      }
      void writeFirstDocNote(registry, projectId, made.node, target, draftId).then(
        (wrote) => {
          if (!wrote && scheme === "space") {
            clearOptimisticNoteChapterLink(queryClient, projectId, made.node, draftId);
          }
        },
        () => {
          if (scheme === "space") {
            clearOptimisticNoteChapterLink(queryClient, projectId, made.node, draftId);
          }
        },
      );
      armEditorFocus(made.node, "end");
      void openCreated(
        {
          documentId: made.node,
          contextLocation: { scheme, path: made.path },
          documentName: name,
          opener: documentTabKey(target.documentId),
        },
        async () => {
          await openInEditor({
            documentId: made.node,
            title: name,
            fromDocumentId: target.documentId,
            ...(draftId ? { draftId } : {}),
          });
        },
      );
      return made;
    },
    [create, draftId, openCreated, openInEditor, projectId, queryClient, registry, trees],
  );

  const createUnlinkedNote = useCallback(
    (folder: { scheme: CreatableLinkScheme; folderPath: string }, fromDocumentId?: string) => {
      const tree = trees[folder.scheme].tree;
      const name = uniqueNoteName(tree, folder.folderPath, t`Untitled note`);
      const made = create({
        scheme: folder.scheme,
        folderPath: folder.folderPath,
        name,
      });
      if (!made) return null;
      armEditorFocus(made.node, "start");
      void openCreated(
        {
          documentId: made.node,
          contextLocation: { scheme: folder.scheme, path: made.path },
          documentName: name,
          ...(fromDocumentId ? { opener: documentTabKey(fromDocumentId) } : {}),
        },
        async () => {
          await openInEditor({
            documentId: made.node,
            title: name,
            ...(fromDocumentId ? { fromDocumentId } : {}),
            ...(draftId ? { draftId } : {}),
          });
        },
      );
      return made;
    },
    [create, draftId, openCreated, openInEditor, trees],
  );

  return { createNoteForDoc, createUnlinkedNote };
}
