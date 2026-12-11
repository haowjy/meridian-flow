import { t } from "@lingui/core/macro";
import { parseToolAddress } from "@meridian/contracts/address";
import { closeHistory } from "@tiptap/pm/history";
import { type NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  type ComposerReferenceAttrs,
  composerReferenceContent,
  pickedRowAttrs,
} from "@/client/chat-submissions/composer-document";
import { LinkChipRemoveButton } from "@/components/app/link-chip/LinkChipMedia";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { EntryName } from "@/components/ui/entry-name";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import {
  createDomInputSuggestionTransport,
  createReferenceBrowserController,
  type DocumentReference,
} from "@/core/completion";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";
import { linkChipAttributes, referenceChip } from "@/core/editor/links";
import { editorSuggestionHost } from "@/core/editor/suggestion-host";
import { twinSuffix } from "@/core/project-tree/tree-view";
import { ReferenceSuggestionMenu } from "@/features/editor/surfaces/link/AtReferenceMenu";
import { FolderMenu, useFolderMenuHost } from "@/features/project/context/FolderMenu";
import {
  attachmentHoverProps,
  attachmentKeyForDocument,
  classifyAttachmentMedia,
  isUploadUri,
  setLinkedHover,
  UploadChipMedia,
} from "../attachments";

export type ComposerReferenceRuntime = {
  onOpen?: (reference: DocumentReference) => void;
  catalog: ReferenceBrowserCatalog | null;
  subscribeCatalog?: (listener: () => void) => () => void;
};

const subscribeNone = () => () => {};

export function ComposerReferenceMenu({
  editor,
  node,
  getPos,
  readRuntime,
}: NodeViewProps & {
  readRuntime: () => ComposerReferenceRuntime;
}) {
  const reference = node.attrs.reference as ComposerReferenceAttrs;
  const [editing, setEditing] = useState<"destination" | "label" | null>(null);
  const changeAfterClose = useRef<"destination" | "label" | null>(null);
  const label = reference.displayText ?? reference.label;
  const parsed = parseToolAddress(reference.uri);
  const uploadUri = isUploadUri(reference.uri);
  const suffix =
    reference.displayText === undefined && parsed && !uploadUri
      ? twinSuffix(parsed.path)
      : undefined;
  const spoken = suffix ? `${label}~${suffix}` : label;
  const runtime = readRuntime();
  const unavailable = useSyncExternalStore(
    runtime.subscribeCatalog ?? subscribeNone,
    () => {
      const current = readRuntime().catalog;
      return (
        reference.kind === "document" &&
        !reference.upload &&
        Boolean(
          current?.isReferenceMissing?.({
            kind: "file",
            id: reference.documentId,
            authority: reference.authority,
          }),
        )
      );
    },
    () => false,
  );
  const follow =
    reference.kind === "document" && !unavailable && runtime.onOpen
      ? () => readRuntime().onOpen?.(reference)
      : undefined;
  const folderHost = useFolderMenuHost();
  // Closing the menu or popover puts the caret after the pill, as clicking the pill does, so
  // Enter sends and typing continues.
  const focus = () => {
    const position = getPos();
    if (position !== undefined && editor.isEditable)
      editor.commands.focus(position + node.nodeSize, { scrollIntoView: false });
  };
  const replace = (next: ComposerReferenceAttrs | null) => {
    const position = getPos();
    if (
      position === undefined ||
      !editor.isEditable ||
      !editor.state.doc.nodeAt(position)?.eq(node)
    )
      return;
    if (
      next?.kind === "document" &&
      reference.kind === "document" &&
      next.documentId === reference.documentId &&
      next.uri === reference.uri
    )
      next = { ...next, upload: reference.upload };
    const tr = closeHistory(editor.state.tr);
    if (next)
      tr.replaceWith(
        position,
        position + node.nodeSize,
        editor.schema.nodeFromJSON(composerReferenceContent(next)),
      );
    else tr.delete(position, position + node.nodeSize);
    editor.view.dispatch(tr);
    editor.view.dispatch(closeHistory(editor.state.tr));
    setEditing(null);
    editor.commands.focus();
  };
  const isUpload = reference.kind === "document" && !unavailable && uploadUri;
  const uploadMedia = isUpload
    ? classifyAttachmentMedia({
        name: label,
        fileType: reference.fileType,
        imageCapable: reference.imageCapable,
      })
    : null;
  const uploadProjectId =
    isUpload && "projectId" in reference.authority ? reference.authority.projectId : null;
  const uploadKey = isUpload ? attachmentKeyForDocument(reference.documentId) : null;
  const handleOpenClick = (event: React.MouseEvent) => {
    event.preventDefault();
    follow?.();
    const position = getPos();
    if (position !== undefined && editor.isEditable)
      editor.commands.focus(position + node.nodeSize, { scrollIntoView: false });
  };
  const handleOpenKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.stopPropagation();
    event.preventDefault();
    follow?.();
  };
  const chipElement =
    reference.kind === "folder" ? (
      <button
        type="button"
        data-composer-reference=""
        {...linkChipAttributes(referenceChip(reference))}
        aria-haspopup="menu"
        aria-disabled={!folderHost}
        aria-label={spoken}
      >
        <EntryName name={label} suffix={suffix} />
      </button>
    ) : isUpload && uploadMedia ? (
      <span
        data-composer-reference=""
        data-link-chip-media=""
        {...linkChipAttributes(referenceChip(reference, !unavailable))}
        {...(uploadKey ? attachmentHoverProps(uploadKey) : {})}
      >
        {/* biome-ignore lint/a11y/useSemanticElements: Internal document references have no browser URL. */}
        <span
          className="inline-flex min-w-0 items-center gap-[0.25em] rounded-[var(--radius-sm)]"
          tabIndex={0}
          role="link"
          aria-disabled={!follow}
          aria-description={unavailable ? t`No longer available` : undefined}
          aria-label={spoken}
          onClick={handleOpenClick}
          onKeyDown={handleOpenKeyDown}
        >
          <UploadChipMedia
            projectId={uploadProjectId}
            documentId={reference.documentId}
            name={label}
            fileType={uploadMedia.fileType}
            isImage={uploadMedia.isImage}
          />
          <span className="min-w-0 truncate">
            <EntryName name={label} suffix={suffix} />
          </span>
        </span>
        {editor.isEditable ? (
          <LinkChipRemoveButton
            name={spoken}
            onRemove={() => {
              if (uploadKey) setLinkedHover(editor.view.dom, uploadKey, false);
              replace(null);
            }}
          />
        ) : null}
      </span>
    ) : (
      // biome-ignore lint/a11y/useSemanticElements: Internal document references have no browser URL.
      <span
        data-composer-reference=""
        {...linkChipAttributes(referenceChip(reference, !unavailable))}
        tabIndex={0}
        role="link"
        aria-disabled={!follow}
        aria-description={unavailable ? t`No longer available` : undefined}
        aria-label={spoken}
        onClick={handleOpenClick}
        onKeyDown={handleOpenKeyDown}
      >
        <EntryName name={label} suffix={suffix} />
      </span>
    );
  return (
    <NodeViewWrapper as="span" contentEditable={false}>
      <Popover
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      >
        <ContextMenu>
          <PopoverAnchor asChild>
            <ContextMenuTrigger asChild>
              {reference.kind === "folder" && folderHost ? (
                <FolderMenu host={folderHost} folderId={reference.folderId}>
                  {chipElement}
                </FolderMenu>
              ) : (
                chipElement
              )}
            </ContextMenuTrigger>
          </PopoverAnchor>
          <ContextMenuContent
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (changeAfterClose.current) {
                setEditing(changeAfterClose.current);
                changeAfterClose.current = null;
              } else if (!editing) focus();
            }}
          >
            <ContextMenuLabel>{label}</ContextMenuLabel>
            <ContextMenuLabel className="max-w-80 break-all pt-0">{reference.uri}</ContextMenuLabel>
            {unavailable ? (
              <p role="status" className="px-2 py-1.5 text-sm text-muted-foreground">
                {t`This file is no longer available.`}
              </p>
            ) : null}
            {follow && !unavailable ? (
              <ContextMenuItem onSelect={follow}>{t`Open link`}</ContextMenuItem>
            ) : null}
            <ContextMenuItem
              onSelect={() => {
                changeAfterClose.current = "label";
              }}
            >{t`Edit display text`}</ContextMenuItem>
            {runtime.catalog ? (
              <ContextMenuItem
                onSelect={() => {
                  changeAfterClose.current = "destination";
                }}
              >{t`Change reference`}</ContextMenuItem>
            ) : null}
            <ContextMenuItem onSelect={() => replace(null)}>{t`Remove reference`}</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        {editing ? (
          <PopoverContent
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              focus();
            }}
          >
            {editing === "label" ? (
              <ReferenceDisplayText reference={reference} onSave={replace} />
            ) : runtime.catalog ? (
              <ReferenceReplacement
                editor={editor}
                catalog={runtime.catalog}
                onSelect={(next) =>
                  replace({ ...next, displayText: reference.displayText ?? next.displayText })
                }
                onClose={() => setEditing(null)}
              />
            ) : null}
          </PopoverContent>
        ) : null}
      </Popover>
    </NodeViewWrapper>
  );
}

function ReferenceReplacement({
  editor,
  catalog,
  onSelect,
  onClose,
}: {
  editor: NodeViewProps["editor"];
  catalog: ReferenceBrowserCatalog;
  onSelect: (reference: ComposerReferenceAttrs) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [input, setInput] = useState<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const moveCaretToEnd = useRef(false);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const driver = useMemo(
    () =>
      createReferenceBrowserController({
        catalog: catalog.port,
        openContext: catalog.openContext,
        label: () => catalog.label,
        onCompleteSegment: ({ prefix }) => {
          moveCaretToEnd.current = true;
          setQuery(prefix);
        },
        onSelect: ({ row }) => selectRef.current(pickedRowAttrs(row)),
        onDismiss: () => closeRef.current(),
      }),
    [catalog],
  );
  useEffect(() => {
    const host = editorSuggestionHost(editor, "chrome");
    if (!input || !host) return;
    const transport = createDomInputSuggestionTransport({
      input,
      driver,
      suggestionHost: host,
      hostLeaseId: id,
      match: ({ value, selection }) =>
        selection.from === selection.to && selection.to === value.length
          ? { query: value, text: value, triggerRange: { from: 0, to: value.length } }
          : null,
    });
    input.focus();
    transport.sync();
    return transport.destroy;
  }, [editor, input, driver, id]);
  useEffect(() => {
    if (!moveCaretToEnd.current) return;
    moveCaretToEnd.current = false;
    if (!input) return;
    input.setSelectionRange(query.length, query.length);
    input.dispatchEvent(new Event("select"));
  }, [input, query]);
  return (
    <>
      <Input
        ref={setInput}
        aria-label={t`Change reference`}
        placeholder={t`Search documents`}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {input ? (
        <ReferenceSuggestionMenu
          editor={editor}
          menu={driver.menu}
          ownerId={id}
          typingElement={input}
        />
      ) : null}
    </>
  );
}

function ReferenceDisplayText({
  reference,
  onSave,
}: {
  reference: ComposerReferenceAttrs;
  onSave: (next: ComposerReferenceAttrs) => void;
}) {
  const id = useId();
  const [text, setText] = useState(reference.displayText ?? reference.label);
  return (
    <form
      className="space-y-[var(--chat-space-block)]"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim())
          onSave({ ...reference, displayText: text === reference.label ? undefined : text });
      }}
    >
      <label className="text-xs text-muted-foreground" htmlFor={id}>{t`Display text`}</label>
      <Input id={id} value={text} onChange={(event) => setText(event.target.value)} />
      <Button type="submit" disabled={!text.trim()}>{t`Save changes`}</Button>
    </form>
  );
}
