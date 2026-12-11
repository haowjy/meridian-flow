import type { WriterReferenceOccurrence } from "@meridian/thread-client";
import type { Editor } from "@tiptap/core";
import { useEffect, useMemo, useState } from "react";
import { AttachmentTileRow } from "./AttachmentTileRow";
import {
  type AttachmentTileItem,
  deriveComposerAttachments,
  deriveSentAttachments,
  removeAttachmentChips,
} from "./attachment-model";

function sameAttachmentItems(
  a: readonly AttachmentTileItem[],
  b: readonly AttachmentTileItem[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      !left ||
      !right ||
      left.key !== right.key ||
      left.count !== right.count ||
      left.name !== right.name
    )
      return false;
  }
  return true;
}

function useComposerAttachments(editor: Editor | null): AttachmentTileItem[] {
  const [items, setItems] = useState<AttachmentTileItem[]>(() =>
    editor && !editor.isDestroyed ? deriveComposerAttachments(editor.state.doc) : [],
  );

  useEffect(() => {
    if (!editor || editor.isDestroyed) {
      setItems((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const sync = () => {
      if (editor.isDestroyed) return;
      setItems((prev) => {
        const next = deriveComposerAttachments(editor.state.doc);
        return sameAttachmentItems(prev, next) ? prev : next;
      });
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
  onOpen,
}: {
  editor: Editor | null;
  projectId: string | null;
  onOpen?: (item: Extract<AttachmentTileItem, { kind: "ready" }>) => void;
}) {
  const items = useComposerAttachments(editor);
  if (items.length === 0) return null;

  return (
    <AttachmentTileRow
      items={items}
      variant="composer"
      projectId={projectId}
      onOpen={onOpen}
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
  references,
  onOpen,
}: {
  projectId: string | null;
  references: readonly WriterReferenceOccurrence[];
  onOpen: (item: Extract<AttachmentTileItem, { kind: "ready" }>) => void;
}) {
  const items = useMemo(() => deriveSentAttachments(references), [references]);
  if (items.length === 0) return null;

  return <AttachmentTileRow items={items} variant="sent" projectId={projectId} onOpen={onOpen} />;
}
