import { t } from "@lingui/core/macro";
import { classifyDocumentKind } from "@meridian/contracts/address";
import type { Editor } from "@tiptap/core";
import { Check, Copy, ExternalLink, FilePlus, Pencil, Unlink, Upload } from "lucide-react";
import { type CSSProperties, type DragEvent, type Ref, useEffect, useState } from "react";

import { IconButton } from "@/components/ui/icon-button";
import { editorChromeAttributes, getEditorChrome } from "@/core/editor/chrome";
import { fileDropHost, pickFileForUpload, replaceFileChip } from "@/core/editor/file-drop";
import {
  canFollowLink,
  type LinkRange,
  type LinkResolutionEntry,
  type LinkTarget,
  linkAnswerFollowable,
  linkTargetHref,
  linkTargetLabel,
} from "@/core/editor/links";
import { followLinkFrom, openLinkForm, removeLinkAt } from "@/core/editor/links/editor";
import { useEditorScope } from "@/features/editor/editor-scope";
import { cn } from "@/lib/utils";

import { DocumentPreview } from "./DocumentPreviewContent";
import { copyEditorLink, linkKindIcon } from "./link-helpers";
import { resolveMissingLinkCreation } from "./link-location";
import { useCreateAndOpenDocument } from "./useCreateAndOpenDocument";
import { useLinkSurface } from "./useLinkSurface";

export type LinkPreviewCardProps = {
  editor: Editor;
  target: LinkTarget;
  refValue: string | null;
  resolution: LinkResolutionEntry | null;
  range: LinkRange | null;
  visible: boolean;
  style?: CSSProperties;
  cardRef?: Ref<HTMLDivElement>;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
  onClose?: () => void;
};

export function LinkPreviewCard({
  editor,
  target,
  refValue,
  resolution,
  range,
  visible,
  style,
  cardRef,
  onPointerEnter,
  onPointerLeave,
  onClose,
}: LinkPreviewCardProps) {
  const surface = useLinkSurface(editor);
  const chrome = getEditorChrome(editor);
  const { projectId, holderUri } = useEditorScope();
  const [copied, setCopied] = useState(false);
  const [dropActive, setDropActive] = useState(false);

  const href = linkTargetHref(target);
  const isExternal = target.kind === "external";
  const isDocument = resolution?.state === "document";
  const isFolder = resolution?.state === "folder";
  const isMissing = resolution?.state === "missing";
  const isGone = resolution?.state === "gone";
  const isUploading = resolution?.state === "uploading";
  const isAbandoned = resolution?.state === "abandoned";
  const isNote = isDocument && classifyDocumentKind(resolution.document.path) === "note";
  const documentId = isDocument ? resolution.document.documentId : null;
  const rawCreation = isMissing ? resolveMissingLinkCreation(href, holderUri) : null;
  const { createAndOpen, hasScratchTarget } = useCreateAndOpenDocument(rawCreation?.scratchOwner);
  const creation =
    rawCreation && (rawCreation.scheme !== "scratch" || hasScratchTarget) ? rawCreation : null;

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1_500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const title = isDocument
    ? resolution.document.title
    : isFolder
      ? resolution.folder.title
      : linkTargetLabel(target);

  const followable =
    canFollowLink(target, surface?.navigator ?? null) &&
    linkAnswerFollowable(resolution, { ref: refValue });

  const canMutate = editor.isEditable && range !== null;
  const canReupload = isAbandoned && canMutate && fileDropHost(editor) !== null;

  const handleOpen = () => {
    if (!followable) return;
    followLinkFrom(editor, { ref: refValue, href });
    onClose?.();
  };

  const handleCopy = () => {
    void copyEditorLink(editor, { href, internal: !isExternal, range }).then((result) => {
      if (result.status === "done") setCopied(true);
    });
  };

  const handleEdit = () => {
    if (!canMutate || !range || editor.isDestroyed) return;
    editor.commands.setTextSelection(range);
    openLinkForm(editor);
    onClose?.();
  };

  const handleUnlink = () => {
    if (!canMutate || !range || editor.isDestroyed) return;
    removeLinkAt(editor, range);
    onClose?.();
  };

  const handleCreate = () => {
    if (!creation) return;
    if (!createAndOpen(creation)) {
      followLinkFrom(editor, { ref: refValue, href });
    }
    onClose?.();
  };

  const handleReupload = () => {
    if (!canReupload || !range) return;
    pickFileForUpload((file) => {
      void replaceFileChip(editor, { ...range, ref: refValue }, file);
      onClose?.();
    });
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!canReupload) return;
    if (!Array.from(event.dataTransfer.types).includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    if (!dropActive) setDropActive(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!dropActive) return;
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDropActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!canReupload || !range) return;
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    event.preventDefault();
    event.stopPropagation();
    setDropActive(false);
    void replaceFileChip(editor, { ...range, ref: refValue }, file);
    onClose?.();
  };

  const KindIcon = linkKindIcon(
    isExternal
      ? "external"
      : isMissing
        ? "missing"
        : isGone || isAbandoned
          ? "gone"
          : isFolder
            ? "folder"
            : isNote
              ? "note"
              : "doc",
  );

  const chromeAttrs = chrome ? editorChromeAttributes(chrome) : {};

  return (
    <div
      ref={cardRef}
      role="dialog"
      aria-label={title}
      {...chromeAttrs}
      data-link-hint
      data-link-preview-card
      data-note-surface={isNote || undefined}
      data-state={visible ? "open" : "closed"}
      style={style}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onDragOver={canReupload ? handleDragOver : undefined}
      onDragLeave={canReupload ? handleDragLeave : undefined}
      onDrop={canReupload ? handleDrop : undefined}
      className={cn(
        "meridian-link-hint",
        isDocument ? "meridian-link-hint--rich" : "meridian-link-hint--compact",
        dropActive && "border-focus bg-ink-fill",
      )}
    >
      {/* Top row: [icon] Clickable Title  [Copy/Create] [Edit] [Unlink] */}
      <div className="flex items-center gap-1.5">
        <KindIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        {followable ? (
          <button
            type="button"
            onClick={handleOpen}
            className={cn(
              "min-w-0 flex-1 truncate text-left font-medium text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-focus",
              isExternal && "font-mono text-[11.5px] font-normal text-muted-foreground",
            )}
          >
            {title}
            {isExternal ? (
              <ExternalLink
                className="ml-1 inline size-3 align-[-2px] text-muted-foreground"
                aria-hidden
              />
            ) : null}
          </button>
        ) : (
          <span
            className={cn(
              "min-w-0 flex-1 truncate font-medium text-foreground",
              isExternal && "font-mono text-[11.5px] font-normal text-muted-foreground",
            )}
          >
            {title}
          </span>
        )}
        <div className="flex shrink-0 items-center gap-0.5">
          {isAbandoned ? (
            canReupload ? (
              <button
                type="button"
                onClick={handleReupload}
                className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-foreground hover:bg-ink-fill focus-visible:outline-2 focus-visible:outline-focus"
              >
                <Upload className="size-3" aria-hidden />
                {t`Upload again`}
              </button>
            ) : null
          ) : isMissing && creation ? (
            <button
              type="button"
              onClick={handleCreate}
              className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-foreground hover:bg-ink-fill focus-visible:outline-2 focus-visible:outline-focus"
            >
              <FilePlus className="size-3" aria-hidden />
              {t`Create`}
            </button>
          ) : (
            <IconButton
              size="xs"
              variant="ghost"
              label={copied ? t`Copied` : isExternal ? t`Copy link address` : t`Copy reference`}
              onClick={handleCopy}
            >
              {copied ? (
                <Check className="size-3.5" aria-hidden />
              ) : (
                <Copy className="size-3.5" aria-hidden />
              )}
            </IconButton>
          )}
          {canMutate && !isAbandoned ? (
            <IconButton size="xs" variant="ghost" label={t`Edit link`} onClick={handleEdit}>
              <Pencil className="size-3.5" aria-hidden />
            </IconButton>
          ) : null}
          {canMutate ? (
            <IconButton size="xs" variant="ghost" label={t`Remove link`} onClick={handleUnlink}>
              <Unlink className="size-3.5" aria-hidden />
            </IconButton>
          ) : null}
        </div>
      </div>

      {/* Rich miniature Markdown preview (existing Note or Document only) */}
      {isDocument && projectId && documentId ? (
        followable ? (
          <button
            type="button"
            onClick={handleOpen}
            className="block w-full cursor-pointer text-left focus-visible:outline-2 focus-visible:outline-focus"
          >
            <DocumentPreview projectId={projectId} documentId={documentId} enabled={visible} />
          </button>
        ) : (
          <DocumentPreview projectId={projectId} documentId={documentId} enabled={visible} />
        )
      ) : null}

      {/* Compact status note for Missing / Gone / Uploading / Abandoned targets */}
      {isMissing ? (
        <div className="text-[11px] text-muted-foreground">{t`Doesn't exist yet`}</div>
      ) : null}
      {isGone ? (
        <div className="text-[11px] text-muted-foreground">{t`No longer available`}</div>
      ) : null}
      {isUploading ? <div className="text-[11px] text-muted-foreground">{t`Uploading`}</div> : null}
      {isAbandoned ? (
        <div className="text-[11px] text-muted-foreground">
          {canReupload
            ? t`This file never arrived. Drop a file here or upload it again.`
            : t`This file never arrived.`}
        </div>
      ) : null}
    </div>
  );
}
