import { t } from "@lingui/core/macro";
import {
  createContext,
  isValidElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

import {
  classifyLinkTarget,
  type LinkAnswerCache,
  type LinkRequester,
  type LinkResolutionEntry,
  type LinkTarget,
  linkChip,
  linkChipAttributes,
  linkTargetHref,
  MIDDLE_BUTTON,
  referenceChip,
} from "@/core/editor/links";
import {
  attachmentKeyForDocument,
  InlineUploadChip,
  inferUploadFileType,
  isImageAttachment,
  isUploadUri,
  uploadNameFromUri,
  useUploadThumbnailUrl,
} from "@/features/chat/attachments";
import { useReferenceDrag } from "@/features/project/context/entry-drag/reference-source";
import { useProjectDocumentNavigationProjectId } from "@/features/project/context/open-project-document";

export type TranscriptLinkNavigation = {
  follow(target: LinkTarget, options?: { background?: boolean }): void;
  openFolder?: (folderId: string) => void;
  canFollow(target: LinkTarget): boolean;
  resolution: LinkAnswerCache | null;
  watch: LinkRequester["watch"];
};

export const TranscriptLinkNavigationContext = createContext<TranscriptLinkNavigation | undefined>(
  undefined,
);

export type TranscriptReferenceResolution = { kind: "document" | "folder"; id: string } & (
  | { available: true; uri: string; label: string }
  | { available: false }
);

export function referenceKey(kind: "document" | "folder", id: string): string {
  return `${kind}:${id}`;
}
export const TranscriptReferenceContext = createContext<{
  resolutions?: ReadonlyMap<string, TranscriptReferenceResolution>;
  onOpen?: (documentId: string, options?: { background?: boolean }) => void;
}>({});

export function TranscriptReference({
  children,
  "data-document-id": documentId,
  "data-folder-id": folderId,
  "data-uri": uri,
  "data-target-href": targetHref,
  "data-authored-label": authoredLabel,
  "data-unavailable": unavailableAttr,
}: {
  children?: ReactNode;
  "data-document-id"?: string;
  "data-folder-id"?: string;
  "data-uri"?: string;
  "data-target-href"?: string;
  "data-authored-label"?: string;
  "data-unavailable"?: string;
}) {
  const { resolutions, onOpen } = useContext(TranscriptReferenceContext);
  const navigation = useContext(TranscriptLinkNavigationContext);
  const target = targetHref ? classifyLinkTarget(targetHref) : null;
  const trigger = useRef<HTMLSpanElement>(null);
  const notSent = unavailableAttr === "true";
  const exact = documentId
    ? { kind: "document" as const, id: documentId }
    : folderId
      ? { kind: "folder" as const, id: folderId }
      : null;
  const candidate = exact && !notSent ? resolutions?.get(referenceKey(exact.kind, exact.id)) : null;
  const resolution =
    candidate && exact && candidate.kind === exact.kind && candidate.id === exact.id
      ? candidate
      : null;
  const syntax = !exact && target ? target : null;
  const syntaxFollowable = Boolean(syntax && navigation?.canFollow(syntax));
  const unfollowable = Boolean(syntax && !syntaxFollowable);
  const answer = useLinkAnswer(
    syntax && !unfollowable ? navigation : undefined,
    syntax ? linkTargetHref(syntax) : null,
  );
  const gone = Boolean(exact) && (notSent || resolution?.available === false);
  const targetFolderId =
    exact?.kind === "folder"
      ? exact.id
      : answer?.state === "folder"
        ? answer.folder.folderId
        : null;
  const openFolder = targetFolderId && !gone ? navigation?.openFolder : undefined;
  const projectId = useProjectDocumentNavigationProjectId();
  const isUpload = Boolean(
    exact?.kind === "document" && !notSent && uri && isUploadUri(uri) && !gone,
  );
  const uploadName =
    isUpload && uri
      ? (resolution?.available ? resolution.label : plainTextOf(children).trim()) ||
        uploadNameFromUri(uri, exact?.id ?? "")
      : "";
  const uploadFileType = isUpload ? inferUploadFileType(null, uploadName) : "binary";
  const uploadIsImage = isUpload && isImageAttachment(uploadFileType, uploadName);
  const uploadThumb = useUploadThumbnailUrl(
    projectId,
    exact?.kind === "document" ? exact.id : null,
    isUpload && uploadIsImage,
  );
  const follow = notSent
    ? undefined
    : openFolder && targetFolderId
      ? () => openFolder(targetFolderId)
      : exact?.kind === "document"
        ? (resolution?.available || isUpload) && onOpen
          ? (options?: { background?: boolean }) => onOpen(exact.id, options)
          : undefined
        : navigation && syntax && syntaxFollowable
          ? (options?: { background?: boolean }) => navigation.follow(syntax, options)
          : undefined;
  const label = authoredLabel !== "true" && resolution?.available ? resolution.label : children;
  const drag = useReferenceDrag(
    exact && !notSent && resolution?.available
      ? {
          ref: { kind: exact.kind === "document" ? "file" : "folder", id: exact.id },
          name: resolution.label,
        }
      : null,
  );
  if (unfollowable) return <span title={targetHref}>{label}</span>;
  const chip = exact
    ? referenceChip(
        { kind: exact.kind, uri: uri ?? "" },
        !notSent && (resolution?.available ?? true),
      )
    : syntax && linkChip(syntax, answer, navigation?.resolution?.baseUri ?? null);
  const missing =
    chip?.state === "draft"
      ? t`In a draft`
      : chip?.state !== "dashed"
        ? undefined
        : notSent
          ? t`Image wasn't sent`
          : gone
            ? t`No longer available`
            : t`Doesn't exist yet`;
  const labelText = notSent ? plainTextOf(label).trim() : "";
  const accessibleLabel =
    notSent && missing ? (labelText ? `${labelText}, ${missing}` : missing) : undefined;
  const element =
    isUpload && exact?.kind === "document" ? (
      <InlineUploadChip
        hoverKey={attachmentKeyForDocument(exact.id)}
        name={uploadName}
        fileType={uploadFileType}
        isImage={uploadIsImage}
        thumbnailUrl={uploadThumb.src}
        onThumbnailError={uploadThumb.onError}
        onOpen={(event) => {
          const background = event.metaKey || event.ctrlKey;
          follow?.(background ? { background: true } : undefined);
        }}
        chipProps={{
          role: "link",
          tabIndex: 0,
          "aria-disabled": !follow,
          "aria-label": uploadName,
          ...drag,
          onAuxClick: (event) => {
            if (event.button === MIDDLE_BUTTON) follow?.({ background: true });
          },
          onKeyDown: (event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              follow?.();
            }
          },
        }}
      />
    ) : (
      // biome-ignore lint/a11y/useSemanticElements: Internal document references have no browser URL.
      <span
        ref={trigger}
        role="link"
        tabIndex={0}
        aria-disabled={!follow}
        aria-label={accessibleLabel}
        aria-description={notSent ? undefined : missing}
        title={chip?.state === "draft" ? missing : undefined}
        data-link-detail={notSent ? missing : undefined}
        {...(chip ? linkChipAttributes(chip) : {})}
        {...drag}
        onClick={(event) => {
          const background = event.metaKey || event.ctrlKey;
          follow?.(background ? { background: true } : undefined);
        }}
        onAuxClick={(event) => {
          if (event.button === MIDDLE_BUTTON) follow?.({ background: true });
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            follow?.();
          }
        }}
      >
        {label}
      </span>
    );
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{element}</ContextMenuTrigger>
      <ContextMenuContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
      >
        <ContextMenuLabel>{label}</ContextMenuLabel>
        {notSent && missing ? (
          <ContextMenuLabel className="max-w-80 break-all pt-0">{missing}</ContextMenuLabel>
        ) : uri || targetHref ? (
          <ContextMenuLabel className="max-w-80 break-all pt-0">
            {uri ?? targetHref}
          </ContextMenuLabel>
        ) : null}
        {follow ? (
          <ContextMenuItem onSelect={() => follow()}>{t`Open link`}</ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function InlineCodeReference({
  target,
  children,
}: {
  target: Extract<LinkTarget, { kind: "address" }>;
  children: ReactNode;
}) {
  const navigation = useContext(TranscriptLinkNavigationContext);
  const canFollow = Boolean(navigation?.canFollow(target));
  const answer = useLinkAnswer(canFollow ? navigation : undefined, canFollow ? target.uri : null);
  if (answer?.state === "document" || answer?.state === "folder") {
    return <TranscriptReference data-target-href={target.uri}>{children}</TranscriptReference>;
  }
  return <code>{children}</code>;
}

function plainTextOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(plainTextOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return plainTextOf(node.props.children);
  return "";
}

function useLinkAnswer(
  navigation: TranscriptLinkNavigation | undefined,
  href: string | null,
): LinkResolutionEntry | null {
  const resolution = navigation?.resolution ?? null;
  const watch = navigation?.watch;
  const subscribe = useCallback(
    (listener: () => void) => resolution?.subscribe(listener) ?? (() => {}),
    [resolution],
  );
  const entry = useSyncExternalStore(
    subscribe,
    () => (resolution && href ? resolution.read({ ref: null, href }) : null),
    () => null,
  );
  useEffect(() => (watch && href ? watch({ ref: null, href }) : undefined), [watch, href]);
  return entry;
}
