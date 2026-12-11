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
  attachmentHoverProps,
  attachmentKeyForDocument,
  classifyAttachmentMedia,
  isUploadUri,
  uploadNameFromUri,
} from "@/features/chat/attachments";
import { useReferenceDrag } from "@/features/project/context/entry-drag/reference-source";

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

export const TranscriptReferenceContext = createContext<{
  onOpen?: (documentId: string, options?: { background?: boolean; uri?: string }) => void;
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
  const { onOpen } = useContext(TranscriptReferenceContext);
  const navigation = useContext(TranscriptLinkNavigationContext);
  const target = targetHref ? classifyLinkTarget(targetHref) : null;
  const trigger = useRef<HTMLSpanElement>(null);
  const notSent = unavailableAttr === "true";
  const exact = documentId
    ? { kind: "document" as const, id: documentId }
    : folderId
      ? { kind: "folder" as const, id: folderId }
      : null;
  const syntax = !exact && target ? target : null;
  const syntaxFollowable = Boolean(syntax && navigation?.canFollow(syntax));
  const unfollowable = Boolean(syntax && !syntaxFollowable);
  const exactRef = exact
    ? exact.kind === "document"
      ? `doc:${exact.id}`
      : `folder:${exact.id}`
    : null;
  const lookupLink =
    exact && !notSent
      ? { ref: exactRef, href: targetHref ?? uri ?? "" }
      : syntax && !unfollowable
        ? { ref: null, href: linkTargetHref(syntax) }
        : null;
  const answer = useLinkAnswer(lookupLink ? navigation : undefined, lookupLink);
  const exactGone =
    Boolean(exact) && (notSent || answer?.state === "gone" || answer?.state === "missing");
  const exactAvailable = Boolean(exact) && !exactGone;
  const resolvedLabel =
    exact && answer?.state === "document"
      ? answer.document.title
      : exact && answer?.state === "folder"
        ? answer.folder.title
        : null;
  const resolvedUri =
    exact && answer?.state === "document"
      ? answer.document.uri
      : exact && answer?.state === "folder"
        ? answer.folder.uri
        : (uri ?? "");
  const gone = exactGone;
  const targetFolderId =
    exact?.kind === "folder"
      ? exact.id
      : answer?.state === "folder"
        ? answer.folder.folderId
        : null;
  const openFolder = targetFolderId && !gone ? navigation?.openFolder : undefined;
  const isUpload = Boolean(
    exact?.kind === "document" && !notSent && resolvedUri && isUploadUri(resolvedUri) && !gone,
  );
  const uploadName =
    isUpload && resolvedUri
      ? (resolvedLabel ?? plainTextOf(children).trim()) ||
        uploadNameFromUri(resolvedUri, exact?.id ?? "")
      : "";
  const uploadMedia = isUpload ? classifyAttachmentMedia({ name: uploadName }) : null;
  const follow = notSent
    ? undefined
    : openFolder && targetFolderId
      ? () => openFolder(targetFolderId)
      : exact?.kind === "document"
        ? exactAvailable && onOpen
          ? (options?: { background?: boolean }) =>
              onOpen(exact.id, resolvedUri ? { ...options, uri: resolvedUri } : options)
          : undefined
        : navigation && syntax && syntaxFollowable
          ? (options?: { background?: boolean }) => navigation.follow(syntax, options)
          : undefined;
  const label = authoredLabel !== "true" && resolvedLabel ? resolvedLabel : children;
  const drag = useReferenceDrag(
    exact && exactAvailable
      ? {
          ref: { kind: exact.kind === "document" ? "file" : "folder", id: exact.id },
          name: resolvedLabel ?? plainTextOf(children).trim(),
          kind: exact.kind === "folder" ? "folder" : isUpload && uploadMedia ? "asset" : "document",
        }
      : null,
  );
  if (unfollowable) return <span title={targetHref}>{label}</span>;
  const chip = exact
    ? referenceChip({ kind: exact.kind, uri: resolvedUri }, exactAvailable)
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
  const uploadHover =
    isUpload && exact?.kind === "document"
      ? attachmentHoverProps(attachmentKeyForDocument(exact.id))
      : undefined;
  const element = (
    // biome-ignore lint/a11y/useSemanticElements: Internal document references have no browser URL.
    <span
      ref={trigger}
      role="link"
      tabIndex={0}
      aria-disabled={!follow}
      aria-label={accessibleLabel}
      aria-description={notSent ? undefined : missing}
      title={chip?.state === "draft" ? missing : isUpload ? uploadName : undefined}
      data-link-detail={notSent ? missing : undefined}
      {...(chip ? linkChipAttributes(chip) : {})}
      {...uploadHover}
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
  const answer = useLinkAnswer(
    canFollow ? navigation : undefined,
    canFollow ? { ref: null, href: target.uri } : null,
  );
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
  link: { ref: string | null; href: string } | null,
): LinkResolutionEntry | null {
  const resolution = navigation?.resolution ?? null;
  const watch = navigation?.watch;
  const ref = link?.ref ?? null;
  const href = link?.href ?? null;
  const subscribe = useCallback(
    (listener: () => void) => resolution?.subscribe(listener) ?? (() => {}),
    [resolution],
  );
  const read = () => (resolution && href !== null ? resolution.read({ ref, href }) : null);
  const entry = useSyncExternalStore(subscribe, read, read);
  useEffect(() => (watch && href !== null ? watch({ ref, href }) : undefined), [watch, ref, href]);
  return entry;
}
