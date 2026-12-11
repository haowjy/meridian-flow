import type { WriterReferenceOccurrence } from "@meridian/thread-client";
import type { Editor } from "@tiptap/core";
import { useEffect, useMemo, useState } from "react";
import { type ChatUpload, useChatUploads } from "@/client/query/useChatUploads";
import { useProjectThreads } from "@/client/query/useProjectThreads";
import { topChatOf } from "@/client/query/useTopChat";
import type { DocumentReference } from "@/core/completion";
import type { KnownDocumentIdentity } from "@/features/project/context/open-project-document";
import { AttachmentTileRow } from "./AttachmentTileRow";
import {
  type AttachmentTileItem,
  deriveComposerAttachments,
  deriveSentAttachments,
  isUploadUri,
  knownUploadIdentity,
  removeAttachmentChips,
} from "./attachment-model";

function useComposerAttachments(editor: Editor | null): AttachmentTileItem[] {
  const [items, setItems] = useState<AttachmentTileItem[]>(() =>
    editor && !editor.isDestroyed ? deriveComposerAttachments(editor.state.doc) : [],
  );

  useEffect(() => {
    if (!editor || editor.isDestroyed) {
      setItems([]);
      return;
    }
    const sync = () => {
      if (editor.isDestroyed) return;
      setItems(deriveComposerAttachments(editor.state.doc));
    };
    sync();
    editor.on("update", sync);
    return () => {
      editor.off("update", sync);
    };
  }, [editor]);

  return items;
}

export function ComposerAttachmentTray({
  editor,
  projectId,
  chatId,
  onOpenReference,
}: {
  editor: Editor | null;
  projectId: string | null;
  chatId: string | null;
  onOpenReference?: (reference: DocumentReference) => void;
}) {
  const items = useComposerAttachments(editor);
  if (items.length === 0) return null;

  return (
    <AttachmentTileRow
      items={items}
      variant="composer"
      projectId={projectId}
      onOpen={
        onOpenReference && projectId
          ? (item) => {
              onOpenReference({
                kind: "document",
                documentId: item.documentId,
                uri: item.uri,
                fileType: item.fileType as DocumentReference["fileType"],
                label: item.name,
                authority: {
                  kind: "chat",
                  projectId,
                  chatId: item.chatThreadId ?? chatId ?? "",
                  chatRef: null,
                },
              });
            }
          : undefined
      }
      onRemove={
        editor
          ? (item) => {
              removeAttachmentChips(editor, item);
              editor.commands.focus(undefined, { scrollIntoView: false });
            }
          : undefined
      }
    />
  );
}

export function SentAttachmentTray({
  projectId,
  threadId,
  references,
  onOpenDocument,
}: {
  projectId: string | null;
  threadId: string;
  references: readonly WriterReferenceOccurrence[];
  onOpenDocument: (documentId: string, known?: KnownDocumentIdentity) => void;
}) {
  const hasUploads = useMemo(
    () =>
      references.some((ref) => ref.kind === "document" && !ref.unavailable && isUploadUri(ref.uri)),
    [references],
  );
  const { threads } = useProjectThreads(projectId ?? "", {
    enabled: Boolean(projectId && hasUploads),
  });
  const thread = threads?.find((candidate) => candidate.id === threadId) ?? null;
  const chatId = topChatOf(thread, threads)?.chatId ?? threadId;
  const { uploads } = useChatUploads(projectId ?? "", hasUploads && projectId ? chatId : null);

  const items = useMemo(() => {
    if (!hasUploads) return [];
    const uploadsById = new Map<string, ChatUpload>(
      uploads.map((upload) => [upload.documentId, upload]),
    );
    return deriveSentAttachments(references, uploadsById, chatId);
  }, [hasUploads, references, uploads, chatId]);

  if (items.length === 0) return null;

  return (
    <AttachmentTileRow
      items={items}
      variant="sent"
      projectId={projectId}
      onOpen={(item) => {
        const known =
          knownUploadIdentity({
            documentId: item.documentId,
            uri: item.uri,
            name: item.name,
            fileType: item.fileType,
            chatThreadId: item.chatThreadId ?? chatId,
          }) ?? undefined;
        onOpenDocument(item.documentId, known);
      }}
    />
  );
}
