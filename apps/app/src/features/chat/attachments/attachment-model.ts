import { parseLinkRef, resolveDocumentHref } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import { filetypeForPath, readSegment } from "@meridian/contracts/protocol";
import { imageCapable, type WriterReferenceOccurrence } from "@meridian/thread-client";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { ComposerPendingUploadAttrs } from "@/client/chat-submissions/composer-document";
import { escapeCssIdent } from "@/lib/css-selector";

export type AttachmentMediaKind = {
  isImage: boolean;
  fileType: string;
};

export type AttachmentTileItem =
  | {
      kind: "pending";
      key: string;
      intakeId: string;
      name: string;
      fileType: string;
      isImage: boolean;
      count: number;
    }
  | {
      kind: "ready";
      key: string;
      documentId: string;
      uri: string;
      name: string;
      fileType: string;
      isImage: boolean;
      count: number;
      chatThreadId: string | null;
    };

export function isUploadUri(uri: string): boolean {
  return parseToolAddress(uri)?.mount.kind === "uploads";
}

export function attachmentKeyForUpload(intakeId: string): string {
  return `upload:${intakeId}`;
}

export function attachmentKeyForDocument(documentId: string): string {
  return `doc:${documentId}`;
}

export function uploadNameFromUri(uri: string, fallback = ""): string {
  const parsed = parseToolAddress(uri);
  if (!parsed) return fallback;
  const segment = parsed.path.split("/").at(-1) ?? "";
  return readSegment(segment).name || fallback;
}

export function classifyAttachmentMedia(input: {
  name: string;
  fileType?: string | null;
  mimeType?: string | null;
  imageCapable?: boolean;
}): AttachmentMediaKind {
  const fileType =
    input.fileType && input.fileType !== "binary" && input.fileType !== "unknown"
      ? input.fileType
      : input.mimeType?.startsWith("image/")
        ? "image"
        : input.mimeType === "application/pdf"
          ? "pdf"
          : filetypeForPath(input.name);
  const isImage = Boolean(
    input.imageCapable ||
      input.mimeType?.startsWith("image/") ||
      imageCapable(fileType) ||
      imageCapable(filetypeForPath(input.name)),
  );
  return { isImage, fileType };
}

export function setLinkedHover(target: Element, key: string, active: boolean): void {
  const scope = target.closest("[data-attachment-scope]");
  if (!scope) return;
  for (const el of scope.querySelectorAll(`[data-attachment-key="${escapeCssIdent(key)}"]`)) {
    if (active) el.setAttribute("data-linked-hover", "true");
    else el.removeAttribute("data-linked-hover");
  }
}

export function attachmentHoverProps(key: string) {
  return {
    "data-attachment-key": key,
    onMouseEnter: (event: { currentTarget: Element }) =>
      setLinkedHover(event.currentTarget, key, true),
    onMouseLeave: (event: { currentTarget: Element }) =>
      setLinkedHover(event.currentTarget, key, false),
  };
}

export function deriveComposerAttachments(doc: PMNode): AttachmentTileItem[] {
  const items: AttachmentTileItem[] = [];
  const byKey = new Map<string, AttachmentTileItem>();

  doc.descendants((node) => {
    if (node.type.name === "composerUpload") {
      const upload = node.attrs.upload as ComposerPendingUploadAttrs | null;
      if (!upload?.intakeId) return;
      const key = attachmentKeyForUpload(upload.intakeId);
      const existing = byKey.get(key);
      if (existing) {
        existing.count += 1;
        return;
      }
      const media = classifyAttachmentMedia({ name: upload.name, mimeType: upload.mimeType });
      const item: AttachmentTileItem = {
        kind: "pending",
        key,
        intakeId: upload.intakeId,
        name: upload.name,
        ...media,
        count: 1,
      };
      byKey.set(key, item);
      items.push(item);
      return;
    }

    if (node.type.name === "reference") {
      const parsedRef = parseLinkRef(node.attrs.ref);
      const resolved = resolveDocumentHref(String(node.attrs.href ?? ""), null);
      if (parsedRef?.kind !== "doc" || !resolved || !isUploadUri(resolved.uri)) return;
      const key = attachmentKeyForDocument(parsedRef.documentId);
      const existing = byKey.get(key);
      if (existing) {
        existing.count += 1;
        return;
      }
      const name =
        String(node.attrs.label ?? "") || uploadNameFromUri(resolved.uri, parsedRef.documentId);
      const media = classifyAttachmentMedia({
        name,
        imageCapable: Boolean(node.attrs.imageCapable),
      });
      const item: AttachmentTileItem = {
        kind: "ready",
        key,
        documentId: parsedRef.documentId,
        uri: resolved.uri,
        name,
        ...media,
        count: 1,
        chatThreadId: null,
      };
      byKey.set(key, item);
      items.push(item);
    }
  });

  return items;
}

export function deriveSentAttachments(
  references: readonly WriterReferenceOccurrence[],
): AttachmentTileItem[] {
  const items: AttachmentTileItem[] = [];
  const byKey = new Map<string, AttachmentTileItem>();

  for (const ref of references) {
    if (ref.kind !== "document" || ref.unavailable || !isUploadUri(ref.uri)) continue;
    const key = attachmentKeyForDocument(ref.documentId);
    const existing = byKey.get(key);
    if (existing) {
      existing.count += 1;
      continue;
    }
    const name = uploadNameFromUri(ref.uri, ref.documentId);
    const media = classifyAttachmentMedia({ name });
    const item: AttachmentTileItem = {
      kind: "ready",
      key,
      documentId: ref.documentId,
      uri: ref.uri,
      name,
      ...media,
      count: 1,
      chatThreadId: null,
    };
    byKey.set(key, item);
    items.push(item);
  }

  return items;
}

export function removeAttachmentChips(editor: Editor, item: AttachmentTileItem): void {
  if (editor.isDestroyed || !editor.isEditable) return;
  const ranges: Array<{ from: number; to: number }> = [];
  editor.state.doc.descendants((node, pos) => {
    if (item.kind === "pending" && node.type.name === "composerUpload") {
      const upload = node.attrs.upload as ComposerPendingUploadAttrs | null;
      if (upload?.intakeId === item.intakeId) {
        ranges.push({ from: pos, to: pos + node.nodeSize });
      }
      return;
    }
    if (item.kind === "ready" && node.type.name === "reference") {
      const parsedRef = parseLinkRef(node.attrs.ref);
      if (parsedRef?.kind === "doc" && parsedRef.documentId === item.documentId) {
        ranges.push({ from: pos, to: pos + node.nodeSize });
      }
    }
  });
  if (ranges.length === 0) return;
  const tr = editor.state.tr;
  for (let i = ranges.length - 1; i >= 0; i -= 1) {
    const range = ranges[i];
    if (range) tr.delete(range.from, range.to);
  }
  editor.view.dispatch(tr);
}
