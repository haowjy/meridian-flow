import { t } from "@lingui/core/macro";
import { storedHref } from "@meridian/contracts";
import { isAddressRoot, parseToolAddress } from "@meridian/contracts/address";
import { classifyUnavailableReference } from "@meridian/contracts/protocol";
import {
  createContext,
  type DragEvent,
  isValidElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { isUploadUri } from "@/client/chat-submissions/composer-document";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

import type { ReferenceSubject } from "@/core/editor/landing/drag-payload";
import {
  classifyLinkTarget,
  type LinkAnswerCache,
  type LinkRequester,
  type LinkResolutionEntry,
  type LinkTarget,
  linkChip,
  linkChipAttributes,
  linkChipDetail,
  linkTargetHref,
  MIDDLE_BUTTON,
  referenceChip,
} from "@/core/editor/links";
import {
  attachmentHoverProps,
  attachmentKeyForDocument,
  isFileAttachmentUri,
} from "@/core/uploads/attachments";

export type TranscriptLinkNavigation = {
  follow(target: LinkTarget, options?: { background?: boolean; draftId?: string | null }): void;
  openFolder?: (folderId: string) => void;
  canFollow(target: LinkTarget): boolean;
  resolution: LinkAnswerCache | null;
  watch: LinkRequester["watch"];
  startDrag?: (
    event: Pick<globalThis.DragEvent, "dataTransfer" | "stopPropagation">,
    subject: ReferenceSubject,
  ) => void;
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
    exact && (!notSent || !isUploadUri(uri ?? ""))
      ? { ref: exactRef, href: exactLookupHref(exact, targetHref, uri) }
      : syntax && !unfollowable
        ? { ref: null, href: linkTargetHref(syntax) }
        : null;
  const answer = useLinkAnswer(lookupLink ? navigation : undefined, lookupLink);
  const exactGone =
    Boolean(exact) &&
    (notSent ||
      answer?.state === "gone" ||
      answer?.state === "abandoned" ||
      answer?.state === "missing");
  const exactAvailable = Boolean(exact) && !exactGone;
  const resolvedLabel =
    exact && !notSent && answer?.state === "document"
      ? answer.document.title
      : exact && !notSent && answer?.state === "folder"
        ? answer.folder.title
        : null;
  const resolvedUri =
    exact && !notSent && answer?.state === "document"
      ? answer.document.uri
      : exact && !notSent && answer?.state === "folder"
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
  const isFilePill = Boolean(
    exact?.kind === "document" &&
      exactAvailable &&
      ((answer?.state === "document" && Boolean(answer.document.file)) ||
        (resolvedUri && isFileAttachmentUri(resolvedUri))),
  );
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
  const displayName = resolvedLabel ?? plainTextOf(children).trim();
  const startDrag = navigation?.startDrag;
  const drag =
    exact && exactAvailable && startDrag
      ? {
          draggable: true,
          onDragStart: (event: DragEvent) =>
            startDrag(event, {
              ref: { kind: exact.kind === "document" ? "file" : "folder", id: exact.id },
              name: displayName,
              uri: resolvedUri || undefined,
              kind: exact.kind === "folder" ? "folder" : isFilePill ? "asset" : "document",
            }),
        }
      : undefined;
  if (unfollowable) return <span title={targetHref}>{label}</span>;
  const chip = exact
    ? answer && !notSent
      ? linkChip(
          { kind: "address", addressKind: exact.kind, uri: resolvedUri },
          answer,
          navigation?.resolution?.baseUri ?? null,
        )
      : referenceChip({ kind: exact.kind, uri: resolvedUri }, exactAvailable)
    : syntax && linkChip(syntax, answer, navigation?.resolution?.baseUri ?? null);
  const unavailableKind =
    notSent && exact
      ? classifyUnavailableReference({
          kind: exact.kind,
          uri: resolvedUri,
          exists: answer?.state === "document",
        })
      : null;
  const missing =
    chip?.state === "draft"
      ? t`In a draft`
      : chip?.state !== "dashed"
        ? undefined
        : unavailableKind === "image-not-sent"
          ? t`Image wasn't sent`
          : unavailableKind === "file-not-sent"
            ? t`File wasn't sent`
            : unavailableKind === "no-longer-available" || gone || answer?.state === "gone"
              ? t`No longer available`
              : t`Doesn't exist yet`;
  const labelText = notSent ? plainTextOf(label).trim() : "";
  const accessibleLabel =
    notSent && missing ? (labelText ? `${labelText}, ${missing}` : missing) : undefined;
  const attachmentHover =
    exact?.kind === "document" && exactAvailable
      ? attachmentHoverProps(attachmentKeyForDocument(exact.id))
      : undefined;
  const detail = notSent ? missing : (linkChipDetail(answer, null) ?? undefined);
  const element = (
    // biome-ignore lint/a11y/useSemanticElements: Internal document references have no browser URL.
    <span
      ref={trigger}
      role="link"
      tabIndex={0}
      aria-disabled={!follow}
      aria-label={accessibleLabel}
      aria-description={notSent ? undefined : missing}
      title={chip?.state === "draft" ? missing : isFilePill ? displayName : undefined}
      data-link-detail={detail}
      {...(chip ? linkChipAttributes(chip) : {})}
      {...attachmentHover}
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

function exactLookupHref(
  exact: { kind: "document" | "folder"; id: string },
  targetHref: string | undefined,
  uri: string | undefined,
): string {
  if (targetHref) return targetHref;
  if (!uri) return "";
  const at = parseToolAddress(uri);
  return at && !isAddressRoot(at) ? storedHref({ kind: exact.kind, uri }, "") : uri;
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
