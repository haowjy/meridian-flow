import { parseToolAddress } from "@meridian/contracts/address";
import {
  classifyFiletype,
  filetypeForKnownPath,
  readSegment,
  splitExtension,
} from "@meridian/contracts/protocol";
import { isUploadUri } from "@/client/chat-submissions/composer-document";
import { escapeCssIdent } from "@/lib/css-selector";

export { isUploadUri } from "@/client/chat-submissions/composer-document";

export function uploadNameFromUri(uri: string, fallback = ""): string {
  const parsed = parseToolAddress(uri);
  if (!parsed) return fallback;
  const segment = parsed.path.split("/").at(-1) ?? "";
  return readSegment(segment).name || fallback;
}

export function isFileAttachmentUri(uri: string): boolean {
  if (isUploadUri(uri)) return true;
  const known = filetypeForKnownPath(uri);
  if (known !== null) return classifyFiletype(known).kind === "binary";
  return splitExtension(uploadNameFromUri(uri)).extension.length > 0;
}

export function attachmentKeyForDocument(documentId: string): string {
  return `doc:${documentId}`;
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
