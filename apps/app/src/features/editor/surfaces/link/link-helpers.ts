import type { Editor } from "@tiptap/core";
import {
  FileQuestion,
  FileText,
  FileX,
  Folder,
  Globe,
  type LucideIcon,
  StickyNote,
} from "lucide-react";

import type { LinkRange } from "@/core/editor/links";
import { writeClipboardRichText, writeClipboardText } from "@/features/editor/clipboard";

export type LinkDisplayKind = "external" | "missing" | "gone" | "folder" | "note" | "doc";

const LINK_KIND_ICONS: Record<LinkDisplayKind, LucideIcon> = {
  external: Globe,
  missing: FileQuestion,
  gone: FileX,
  folder: Folder,
  note: StickyNote,
  doc: FileText,
};

export function linkKindIcon(kind: LinkDisplayKind): LucideIcon {
  return LINK_KIND_ICONS[kind];
}

export function copyEditorLink(
  editor: Editor,
  options: { href: string; internal: boolean; range: LinkRange | null },
) {
  const serialized =
    options.internal && options.range && !editor.isDestroyed
      ? editor.view.serializeForClipboard(
          editor.state.doc.slice(options.range.from, options.range.to),
        )
      : null;
  return serialized
    ? writeClipboardRichText(serialized.dom.innerHTML, serialized.text)
    : writeClipboardText(options.href);
}
