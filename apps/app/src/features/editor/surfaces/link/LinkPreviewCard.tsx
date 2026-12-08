import { t } from "@lingui/core/macro";
import {
  classifyDocumentKind,
  formatAddress,
  parseToolAddress,
  resolveHref,
} from "@meridian/contracts/address";
import { useQuery } from "@tanstack/react-query";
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

import { fetchDocumentProperties } from "@/client/api/document-properties-api";
import { getProjectDocumentRead } from "@/client/api/projects-api";
import { useProjectTrees } from "@/client/query/useProjectTrees";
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
import { draftTreeVersion, LIVE_VERSION } from "@/core/project-tree/tree-version";
import { writeClipboardRichText, writeClipboardText } from "@/features/editor/clipboard";
import { useEditorScope } from "@/features/editor/editor-scope";
import {
  linkCreationTarget,
  useCreateLinkedDocument,
} from "@/features/links/use-create-linked-document";
import { useOpenCreatedDocument } from "@/features/project/review-launch";
import { cn } from "@/lib/utils";

import {
  formatPreviewProperties,
  parseFrontmatterProperties,
  parseMarkdownPreview,
} from "./markdown-preview";
import { useEditorLinkDestination } from "./ProjectLinkRuntime";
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
  const open = useEditorLinkDestination();
  const openCreated = useOpenCreatedDocument(draftId);
  const version = draftId ? draftTreeVersion(draftId) : LIVE_VERSION;
  const { create } = useCreateLinkedDocument(projectId, version);
  const allTrees = useProjectTrees(projectId ?? "", { version });
  const [copied, setCopied] = useState(false);

  const href = linkTargetHref(target);
  const isExternal = target.kind === "external";
  const isDocument = resolution?.state === "document";
  const isFolder = resolution?.state === "folder";
  const isMissing = resolution?.state === "missing";
  const isGone = resolution?.state === "gone";
  const isNote = isDocument && classifyDocumentKind(resolution.document.path) === "note";

  const documentId = isDocument ? resolution.document.documentId : null;
  const fetchEnabled = Boolean(visible && isDocument && projectId && documentId);
  const hasStoredProperties = Boolean(
    documentId && allTrees.find(documentId)?.file.hasProperties === true,
  );

  const readQuery = useQuery({
    queryKey: ["link-preview", "read", projectId, documentId],
    queryFn: ({ signal }) => getProjectDocumentRead(projectId ?? "", documentId ?? "", { signal }),
    enabled: fetchEnabled,
    staleTime: 60_000,
    retry: false,
  });

  const propertiesQuery = useQuery({
    queryKey: ["link-preview", "properties", projectId, documentId],
    queryFn: ({ signal }) => fetchDocumentProperties(projectId ?? "", documentId ?? "", signal),
    enabled: fetchEnabled && hasStoredProperties,
    staleTime: 60_000,
    retry: false,
  });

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

  const storedProperties = formatPreviewProperties(propertiesQuery.data, 4);
  const readMarkdown =
    readQuery.data && "content" in readQuery.data && typeof readQuery.data.content === "string"
      ? readQuery.data.content
      : "";
  const properties =
    storedProperties.length > 0 ? storedProperties : parseFrontmatterProperties(readMarkdown, 4);

  const baseAddress = holderUri ? parseToolAddress(holderUri) : null;
  const resolvedMissing = isMissing ? resolveHref(href, baseAddress) : null;
  const creation = isMissing
    ? linkCreationTarget(resolvedMissing ? formatAddress(resolvedMissing) : null)
    : null;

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
    const made = create(creation);
    if (!made) return;
    onClose?.();
    void openCreated(
      {
        documentId: made.node,
        contextLocation: { scheme: creation.scheme, path: made.path },
        documentName: creation.name,
      },
      async () => {
        await open({ documentId: made.node, focus: true });
      },
    );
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
      {isDocument ? (
        <>
          <div className="meridian-link-preview__frame">
            <MiniatureMarkdownPreview
              loading={readQuery.isPending}
              error={readQuery.isError}
              data={readQuery.data}
            />
          </div>
          {properties.length > 0 ? (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {properties.map((prop) => (
                <span
                  key={prop.key}
                  className="inline-flex max-w-full items-baseline gap-1 truncate rounded bg-ink-fill px-1.5 py-0.5 text-[10.5px] leading-tight text-muted-foreground"
                >
                  <span className="font-medium text-foreground/80">{prop.key}:</span>
                  <span className="truncate">{prop.value}</span>
                </span>
              ))}
            </div>
          ) : null}
        </>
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

function MiniatureMarkdownPreview({
  loading,
  error,
  data,
}: {
  loading: boolean;
  error: boolean;
  data: Awaited<ReturnType<typeof getProjectDocumentRead>> | undefined;
}) {
  if (loading) {
    return (
      <div className="flex flex-col gap-1.5 py-0.5" aria-busy="true">
        <div className="h-2.5 w-2/5 animate-pulse rounded bg-ink-fill" />
        <div className="h-2 w-full animate-pulse rounded bg-ink-fill" />
        <div className="h-2 w-4/5 animate-pulse rounded bg-ink-fill" />
      </div>
    );
  }

  if (error || !data) {
    return <div className="text-[11px] text-muted-foreground">{t`Preview unavailable`}</div>;
  }

  if (data.kind === "binary") {
    if (data.fileType === "image") {
      return <img src={data.url} alt="" className="max-h-24 w-full rounded-sm object-contain" />;
    }
    return <div className="text-[11px] text-muted-foreground">{data.mimeType}</div>;
  }

  const blocks = parseMarkdownPreview(data.content);
  if (blocks.length === 0) {
    return <div className="text-[11px] italic text-muted-foreground">{t`Empty document`}</div>;
  }

  return (
    <div className="meridian-link-preview__doc">
      {blocks.map((block, index) => {
        if (block.kind === "heading") {
          return (
            <div
              key={`${block.kind}-${index}`}
              className={cn(
                "truncate font-semibold text-foreground",
                block.level === 1 && "text-[11.5px] leading-snug",
                block.level === 2 && "mt-0.5 text-[11px] leading-snug",
                block.level === 3 && "mt-0.5 text-[10.5px] leading-snug text-foreground/85",
              )}
            >
              {block.text}
            </div>
          );
        }
        if (block.kind === "list-item") {
          return (
            <div
              key={`${block.kind}-${index}`}
              className="flex items-baseline gap-1 text-[10.5px] leading-snug text-muted-foreground"
            >
              <span className="shrink-0 opacity-60" aria-hidden>
                –
              </span>
              <span className="line-clamp-1">{block.text}</span>
            </div>
          );
        }
        return (
          <p
            key={`${block.kind}-${index}`}
            className="line-clamp-2 text-[10.5px] leading-snug text-muted-foreground"
          >
            {block.text}
          </p>
        );
      })}
    </div>
  );
}
