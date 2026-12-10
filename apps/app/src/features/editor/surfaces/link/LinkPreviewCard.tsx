import { t } from "@lingui/core/macro";
import { classifyDocumentKind } from "@meridian/contracts/address";
import type { Editor } from "@tiptap/core";
import {
  Check,
  Copy,
  ExternalLink,
  FilePlus,
  FileQuestion,
  FileText,
  FileX,
  Folder,
  Globe,
  Pencil,
  StickyNote,
  Unlink,
} from "lucide-react";
import { type CSSProperties, type Ref, useEffect, useState } from "react";

import { IconButton } from "@/components/ui/icon-button";
import { editorChromeAttributes, getEditorChrome } from "@/core/editor/chrome";
import {
  canFollowLink,
  followLinkFrom,
  goneLinkDocumentId,
  type LinkRange,
  type LinkResolutionEntry,
  type LinkTarget,
  linkTargetHref,
  linkTargetLabel,
  openLinkForm,
  removeLinkAt,
} from "@/core/editor/links";
import { writeClipboardRichText, writeClipboardText } from "@/features/editor/clipboard";
import { useEditorScope } from "@/features/editor/editor-scope";
import { cn } from "@/lib/utils";

import { DocumentPreview } from "./DocumentPreviewContent";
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
  const { projectId, draftId, holderUri } = useEditorScope();
  const { createAndOpen, version } = useCreateAndOpenDocument(projectId, draftId);
  const [copied, setCopied] = useState(false);

  const href = linkTargetHref(target);
  const isExternal = target.kind === "external";
  const isDocument = resolution?.state === "document";
  const isFolder = resolution?.state === "folder";
  const isMissing = resolution?.state === "missing";
  const isGone = resolution?.state === "gone";
  const isNote = isDocument && classifyDocumentKind(resolution.document.path) === "note";
  const documentId = isDocument ? resolution.document.documentId : null;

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

  const creation = isMissing ? resolveMissingLinkCreation(href, holderUri) : null;

  const followable =
    canFollowLink(target, surface?.navigator ?? null) &&
    (!isGone || Boolean(goneLinkDocumentId(resolution, { ref: refValue })));

  const canMutate = editor.isEditable && range !== null;

  const handleOpen = () => {
    if (!followable) return;
    followLinkFrom(editor, { ref: refValue, href });
    onClose?.();
  };

  const handleCopy = () => {
    const internal = !isExternal;
    const serialized =
      internal && range && !editor.isDestroyed
        ? editor.view.serializeForClipboard(editor.state.doc.slice(range.from, range.to))
        : null;
    const write = serialized
      ? writeClipboardRichText(serialized.dom.innerHTML, serialized.text)
      : writeClipboardText(href);
    void write.then((result) => {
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

  const KindIcon = isExternal
    ? Globe
    : isMissing
      ? FileQuestion
      : isGone
        ? FileX
        : isFolder
          ? Folder
          : isNote
            ? StickyNote
            : FileText;

  const chromeAttrs = chrome ? editorChromeAttributes(chrome) : {};

  return (
    <div
      ref={cardRef}
      {...chromeAttrs}
      data-link-hint
      data-link-preview-card
      data-state={visible ? "open" : "closed"}
      style={style}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      className={cn(
        "meridian-link-hint",
        isDocument ? "meridian-link-hint--rich" : "meridian-link-hint--compact",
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
          {isMissing && creation ? (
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
          {canMutate ? (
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
        <DocumentPreview
          projectId={projectId}
          documentId={documentId}
          version={version}
          enabled={visible}
        />
      ) : null}

      {/* Compact status note for Missing / Gone targets */}
      {isMissing ? (
        <div className="text-[11px] text-muted-foreground">{t`Doesn't exist yet`}</div>
      ) : null}
      {isGone ? (
        <div className="text-[11px] text-muted-foreground">{t`No longer available`}</div>
      ) : null}
    </div>
  );
}
