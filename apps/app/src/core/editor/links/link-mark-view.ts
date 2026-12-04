import { t } from "@lingui/core/macro";
import { parseLinkRef } from "@meridian/contracts";

import { uploads } from "@/core/uploads/upload-store";

import { classifyLinkKind, commentDocumentIdOf } from "./comment-display";
import { chipLinkTarget, linkChip, linkChipAttributes, linkChipDetail } from "./link-chip";
import { goneLinkDocumentId, type LinkKey, linkKeyOfMark } from "./link-resolution";
import type { MountedLinks } from "./link-storage";
import { linkTargetHref } from "./link-target";

export function drawLinkAnswer(
  element: HTMLElement,
  link: { readonly [attribute: string]: unknown },
  links: MountedLinks | null,
): () => void {
  const stored = linkKeyOfMark(link);
  const target = chipLinkTarget(stored.href);
  if (!links || !target) return () => {};
  const { resolution, requester, comments } = links;
  const key: LinkKey = { ref: stored.ref, href: linkTargetHref(target) };
  const ref = parseLinkRef(stored.ref);
  const uploadOf = ref?.kind === "doc" ? ref.documentId : null;

  const sync = () => {
    const upload = uploadOf === null ? null : uploads.of(uploadOf);
    const entry = resolution.read(key);
    const kind = classifyLinkKind(target, entry, resolution.baseUri);

    if (kind === "comment") {
      const commentId = commentDocumentIdOf(entry, key);
      const gone = entry?.state === "gone" || entry?.state === "missing";
      const status = gone
        ? "gone"
        : ((commentId ? comments.statuses.get(commentId) : undefined) ?? "open");
      const selected = commentId !== null && comments.activeCommentId === commentId;
      const active = selected || (commentId !== null && comments.hoveredCommentId === commentId);

      draw(element, "data-link-kind", "comment");
      draw(element, "data-comment-id", commentId);
      draw(element, "data-comment-status", status);
      draw(
        element,
        "data-comment-resolved-visible",
        status === "resolved" && comments.showResolved ? "true" : null,
      );
      draw(element, "data-comment-active", active ? "true" : null);
      draw(element, "data-comment-selected", selected ? "true" : null);
      draw(element, "data-link-chip", null);
      draw(element, "data-link-chip-icon", null);
      draw(element, "data-link-detail", null);
      draw(element, "data-link-upload", null);
      draw(element, "role", null);
      draw(element, "aria-haspopup", null);
      draw(element, "aria-description", null);
      draw(element, "title", null);
      draw(element, "aria-disabled", null);
      return;
    }

    draw(element, "data-comment-id", null);
    draw(element, "data-comment-status", null);
    draw(element, "data-comment-resolved-visible", null);
    draw(element, "data-comment-active", null);
    draw(element, "data-comment-selected", null);

    draw(element, "data-link-detail", linkChipDetail(entry, upload));
    draw(element, "data-link-upload", upload?.kind ?? null);
    element.style.setProperty(
      "--link-upload-progress",
      upload?.kind === "uploading" && upload.percent !== null ? `${upload.percent}%` : "0%",
    );

    if (kind === "note") {
      draw(element, "data-link-kind", "note");
      draw(element, "data-link-chip", null);
      draw(element, "data-link-chip-icon", null);
      draw(element, "role", "link");
      draw(element, "aria-haspopup", null);
    } else {
      draw(element, "data-link-kind", null);
      const chip = resolution.available ? linkChip(target, entry, resolution.baseUri) : null;
      const attributes = chip ? linkChipAttributes(chip) : null;
      const folder =
        parseLinkRef(stored.ref)?.kind === "folder" ||
        target.addressKind === "folder" ||
        entry?.state === "folder";
      draw(element, "data-link-chip", attributes?.["data-link-chip"] ?? null);
      draw(element, "data-link-chip-icon", attributes?.["data-link-chip-icon"] ?? null);
      draw(element, "role", folder ? "button" : "link");
      draw(element, "aria-haspopup", folder ? "menu" : null);
    }

    const inDraft = entry?.state === "document" && entry.draft ? t`In a draft` : null;
    draw(
      element,
      "aria-description",
      upload?.kind === "failed"
        ? upload.message || t`Upload failed`
        : entry?.state === "gone"
          ? t`No longer available`
          : entry?.state === "missing"
            ? t`Doesn't exist yet`
            : inDraft,
    );
    draw(element, "title", inDraft ?? (typeof link.title === "string" ? link.title : null));
    draw(
      element,
      "aria-disabled",
      entry?.state === "gone" && !goneLinkDocumentId(entry, key) ? "true" : null,
    );
  };

  sync();
  const unsubscribeResolution = resolution.subscribe((uploadsChanged) => {
    if (uploadsChanged && (uploadOf === null || !uploadsChanged.has(uploadOf))) return;
    sync();
  });
  const unsubscribeComments = comments.subscribe(sync);
  const release = requester.watch(key);
  return () => {
    release();
    unsubscribeComments();
    unsubscribeResolution();
  };
}

function draw(element: HTMLElement, name: string, value: string | null): void {
  if (element.getAttribute(name) === value) return;
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}
