import { parseLinkRef, resolveDocumentHref } from "@meridian/contracts";
import { type NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import { LinkChipRemoveButton } from "@/components/app/link-chip/LinkChipMedia";
import { linkChipAttributes } from "@/core/editor/links";
import {
  attachmentHoverProps,
  attachmentKeyForDocument,
  classifyAttachmentMedia,
  isUploadUri,
  setLinkedHover,
} from "./attachment-model";
import { UploadChipMedia } from "./upload-preview-cache";

export function isComposerUploadReference(attrs: Record<string, unknown>): boolean {
  const href = typeof attrs.href === "string" ? attrs.href : "";
  const resolved = href ? resolveDocumentHref(href, null) : null;
  const parsedRef = parseLinkRef(attrs.ref);
  return Boolean(resolved && parsedRef?.kind === "doc" && isUploadUri(resolved.uri));
}

export function ComposerUploadReferenceView({
  editor,
  node,
  getPos,
  projectId,
}: NodeViewProps & { projectId: string | null }) {
  const href = String(node.attrs.href ?? "");
  const parsedRef = parseLinkRef(node.attrs.ref);
  const resolved = resolveDocumentHref(href, null);
  const label = String(node.attrs.label ?? "") || (resolved?.uri ?? href);
  const documentId = parsedRef?.kind === "doc" ? parsedRef.documentId : "";
  const media = classifyAttachmentMedia({
    name: label,
    imageCapable: Boolean(node.attrs.imageCapable),
  });
  const uploadKey = documentId ? attachmentKeyForDocument(documentId) : null;

  const remove = () => {
    const position = getPos();
    if (
      position === undefined ||
      editor.isDestroyed ||
      !editor.isEditable ||
      !editor.state.doc.nodeAt(position)?.eq(node)
    )
      return;
    if (uploadKey) setLinkedHover(editor.view.dom, uploadKey, false);
    editor.view.dispatch(editor.state.tr.delete(position, position + node.nodeSize));
    editor.commands.focus(undefined, { scrollIntoView: false });
  };

  return (
    <NodeViewWrapper as="span" contentEditable={false}>
      <span
        data-link-chip-media=""
        {...linkChipAttributes({ state: "filled", icon: "uploads" })}
        {...(uploadKey ? attachmentHoverProps(uploadKey) : {})}
      >
        {/* biome-ignore lint/a11y/useValidAnchor: Internal document references have no browser URL; LinkSurfaceExtension owns follow. */}
        <a
          data-meridian-link={href}
          className="inline-flex min-w-0 items-center gap-[0.25em] rounded-[var(--radius-sm)] text-inherit no-underline"
          role="link"
          tabIndex={0}
          aria-label={label}
        >
          <UploadChipMedia
            projectId={projectId}
            documentId={documentId}
            name={label}
            fileType={media.fileType}
            isImage={media.isImage}
          />
          <span className="min-w-0 truncate">{label}</span>
        </a>
        {editor.isEditable ? <LinkChipRemoveButton name={label} onRemove={remove} /> : null}
      </span>
    </NodeViewWrapper>
  );
}
