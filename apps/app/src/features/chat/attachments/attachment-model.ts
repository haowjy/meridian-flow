import { parseToolAddress } from "@meridian/contracts/address";
import {
  classifyFiletype,
  filetypeForPath,
  readSegment,
  splitExtension,
} from "@meridian/contracts/protocol";
import { imageCapable, type WriterReferenceOccurrence } from "@meridian/thread-client";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type {
  ComposerPendingUploadAttrs,
  ComposerReferenceAttrs,
} from "@/client/chat-submissions/composer-document";
import { treeFileFromChatUpload } from "@/client/project-shell/open-document-from-file";
import type { ChatUpload } from "@/client/query/useChatUploads";
import type { KnownDocumentIdentity } from "@/features/project/context/open-project-document";

export type AttachmentBadgeTone = "pdf" | "docx" | "default";
export type AttachmentFileIconKind = "pdf" | "spreadsheet" | "code" | "text" | "file";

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

export function inferUploadFileType(
  fileType: string | null | undefined,
  nameOrPath: string,
  mimeType?: string | null,
): string {
  if (fileType && fileType !== "binary" && fileType !== "unknown") return fileType;
  if (mimeType?.startsWith("image/")) return "image";
  if (mimeType === "application/pdf") return "pdf";
  const inferred = filetypeForPath(nameOrPath);
  if (inferred !== "binary") return inferred;
  return fileType || "binary";
}

export function isImageAttachment(
  fileType: string | null | undefined,
  nameOrPath: string,
  mimeType?: string | null,
): boolean {
  if (mimeType?.startsWith("image/")) return true;
  if (imageCapable(fileType)) return true;
  return imageCapable(filetypeForPath(nameOrPath));
}

export function attachmentFileBadge(
  fileType: string,
  name: string,
): { label: string; tone: AttachmentBadgeTone; icon: AttachmentFileIconKind } {
  const ext = splitExtension(name).extension.replace(/^\./, "").toUpperCase();
  switch (fileType) {
    case "pdf":
      return { label: "PDF", tone: "pdf", icon: "pdf" };
    case "docx":
      return { label: "DOCX", tone: "docx", icon: "text" };
    case "csv":
      return { label: "CSV", tone: "default", icon: "spreadsheet" };
    case "markdown":
      return { label: ext || "MD", tone: "default", icon: "text" };
    case "text":
      return { label: ext || "TXT", tone: "default", icon: "text" };
    case "json":
      return { label: "JSON", tone: "default", icon: "code" };
    case "yaml":
      return { label: ext || "YAML", tone: "default", icon: "code" };
    case "python":
      return { label: "PY", tone: "default", icon: "code" };
    case "typescript":
      return { label: ext || "TS", tone: "default", icon: "code" };
    case "javascript":
      return { label: ext || "JS", tone: "default", icon: "code" };
    case "shell":
      return { label: ext || "SH", tone: "default", icon: "code" };
    case "notebook":
      return { label: ext || "NB", tone: "default", icon: "code" };
    default: {
      const short = ext && ext.length <= 4 ? ext : "FILE";
      return {
        label: short,
        tone: short === "PDF" ? "pdf" : short === "DOCX" ? "docx" : "default",
        icon: "file",
      };
    }
  }
}

export function knownUploadIdentity(input: {
  documentId: string;
  uri: string;
  name?: string;
  fileType?: string | null;
  chatThreadId: string;
}): KnownDocumentIdentity | null {
  const parsed = parseToolAddress(input.uri);
  if (parsed?.mount.kind !== "uploads") return null;
  const name = input.name || uploadNameFromUri(input.uri, input.documentId);
  const fileType = inferUploadFileType(input.fileType, parsed.path || name);
  const classified = classifyFiletype(fileType);
  const file = treeFileFromChatUpload(
    {
      documentId: input.documentId,
      uri: input.uri,
      name,
      fileType: fileType as ChatUpload["fileType"],
      editable: classified.kind === "tracked",
      attachedAt: "",
      chatRef: parsed.mount.chatRef ?? null,
    },
    input.chatThreadId,
  );
  if (!file) return null;
  return { scheme: "uploads", file, chatThreadId: input.chatThreadId };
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
      const fileType = inferUploadFileType(null, upload.name, upload.mimeType);
      const item: AttachmentTileItem = {
        kind: "pending",
        key,
        intakeId: upload.intakeId,
        name: upload.name,
        fileType,
        isImage: isImageAttachment(fileType, upload.name, upload.mimeType),
        count: 1,
      };
      byKey.set(key, item);
      items.push(item);
      return;
    }

    if (node.type.name === "composerReference") {
      const ref = node.attrs.reference as ComposerReferenceAttrs | null;
      if (ref?.kind !== "document" || !isUploadUri(ref.uri)) return;
      const key = attachmentKeyForDocument(ref.documentId);
      const existing = byKey.get(key);
      if (existing) {
        existing.count += 1;
        return;
      }
      const name = ref.displayText ?? ref.label;
      const fileType = inferUploadFileType(ref.fileType, name);
      const item: AttachmentTileItem = {
        kind: "ready",
        key,
        documentId: ref.documentId,
        uri: ref.uri,
        name,
        fileType,
        isImage: ref.imageCapable || isImageAttachment(fileType, name),
        count: 1,
        chatThreadId: ref.authority.kind === "chat" ? ref.authority.chatId : null,
      };
      byKey.set(key, item);
      items.push(item);
    }
  });

  return items;
}

export function deriveSentAttachments(
  references: readonly WriterReferenceOccurrence[],
  uploadsById?: ReadonlyMap<string, ChatUpload>,
  chatThreadId?: string | null,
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
    const upload = uploadsById?.get(ref.documentId);
    const name = upload?.name ?? uploadNameFromUri(ref.uri, ref.documentId);
    const fileType = inferUploadFileType(upload?.fileType, name);
    const item: AttachmentTileItem = {
      kind: "ready",
      key,
      documentId: ref.documentId,
      uri: ref.uri,
      name,
      fileType,
      isImage: isImageAttachment(fileType, name),
      count: 1,
      chatThreadId: chatThreadId ?? null,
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
    if (item.kind === "ready" && node.type.name === "composerReference") {
      const ref = node.attrs.reference as ComposerReferenceAttrs | null;
      if (ref?.kind === "document" && ref.documentId === item.documentId) {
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
