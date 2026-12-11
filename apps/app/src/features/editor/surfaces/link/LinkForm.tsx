import { t } from "@lingui/core/macro";
import { documentRef, folderRef, storedHref } from "@meridian/contracts";
import { classifyDocumentKind, parseToolAddress } from "@meridian/contracts/address";
import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import { sourceAddress } from "@meridian/contracts/protocol";
import { imageCapable } from "@meridian/thread-client";
import type { Editor } from "@tiptap/core";
import {
  AlignLeft,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FilePlus,
  FileText,
  Folder,
  Globe,
  Search,
  StickyNote,
  Unlink,
} from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { EntryName } from "@/components/ui/entry-name";
import {
  closedSuggestionMenu,
  createReferenceBrowserController,
  type ReferenceBrowserMeta,
  type ReferenceMenuRow,
  type ReferenceRow,
  type ReferenceTerminalRow,
} from "@/core/completion";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";
import {
  classifyLinkTarget,
  commitLinkDraft,
  type LinkDraft,
  type LinkFormRequest,
  type LinkSurface,
  linkedDocumentName,
  linkInputStepsAsideFromReferences,
  linkKeyOfAttrs,
  linkTargetLabel,
  mapLinkDraft,
  normalizeLinkHref,
  resolveLinkDraft,
} from "@/core/editor/links";
import { EditorPopover, useHeldAnchor } from "@/features/editor/chrome";
import { useEditorScope } from "@/features/editor/editor-scope";
import { useReferenceBrowserCatalog } from "@/features/editor/references/useReferenceBrowserCatalog";
import { cn } from "@/lib/utils";

import { currentFolderForHolder, noteFolderForHolder } from "./link-location";
import { locationDepths, locationLabel, rowFolders } from "./reference-location";
import { useCreateAndOpenDocument } from "./useCreateAndOpenDocument";
import { useLinkResolution } from "./useLinkResolution";

type InternalFilter = "all" | "notes" | "docs";

type IndexedReferenceRow = {
  kind: "reference";
  row: ReferenceRow;
  sourceIndex: number;
  isNote: boolean;
  isCurrent: boolean;
};

type PickerItem =
  | IndexedReferenceRow
  | { kind: "create-note"; name: string; folderPath: string }
  | { kind: "create-doc"; name: string; folderPath: string };

const NO_SUBSCRIPTION = () => () => {};
const closedMenu = () => closedSuggestionMenu<ReferenceMenuRow, ReferenceBrowserMeta>();
const LINK_REFERENCE_KINDS = ["document", "folder"] as const;
const DOMAIN_LIKE_URL = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:[/?#].*)?$/i;

function externalUrlCandidate(raw: string): string | null {
  const value = raw.trim();
  if (!value || /\s/.test(value) || /\.mdx?(?:$|[?#])/i.test(value)) return null;
  if (!linkInputStepsAsideFromReferences(value) && !DOMAIN_LIKE_URL.test(value)) return null;
  const normalized = normalizeLinkHref(value);
  if (!normalized) return null;
  const classified = classifyLinkTarget(normalized);
  return classified?.kind === "external" ? classified.url : null;
}

function isNoteReferenceRow(row: ReferenceRow): boolean {
  if (row.kind !== "file") return false;
  const path = parseToolAddress(row.action.reference.uri)?.path ?? "";
  return classifyDocumentKind(path) === "note";
}

export function LinkForm({
  editor,
  surface,
  form,
  catalog,
}: {
  editor: Editor;
  surface: LinkSurface;
  form: LinkFormRequest;
  catalog?: ReferenceBrowserCatalog | null;
}) {
  const [draft] = useState(() => resolveLinkDraft(editor));
  // The commit reads the range from here, never from render state: an open
  // form outlives the positions it was opened with.
  const draftRef = useHeldAnchor(editor, draft, mapLinkDraft, surface.closeForm);

  return (
    <EditorPopover
      editor={editor}
      id="link-form"
      // Keyed on the open, not the point: floating-ui never sees a fixed
      // anchor move, so a second Ctrl+K at the same caret must remount.
      key={form.seq}
      at={form.at}
      open
      onOpenChange={(next) => {
        if (!next) surface.closeForm();
      }}
      className="w-[23rem] max-w-[calc(100vw-1rem)] p-2.5"
    >
      <UnifiedLinkPicker
        editor={editor}
        draft={draft}
        readDraft={() => draftRef.current}
        onClose={() => surface.closeForm()}
        catalogOverride={catalog}
      />
    </EditorPopover>
  );
}

function UnifiedLinkPicker({
  editor,
  draft,
  readDraft,
  onClose,
  catalogOverride,
}: {
  editor: Editor;
  draft: LinkDraft;
  readDraft: () => LinkDraft | null;
  onClose: () => void;
  catalogOverride?: ReferenceBrowserCatalog | null;
}) {
  const { projectId, workId, rootThreadId, documentId, holderUri } = useEditorScope();
  const { create, openMade, trees } = useCreateAndOpenDocument();
  const scopeCatalog = useReferenceBrowserCatalog({
    projectId: catalogOverride !== undefined ? null : projectId,
    workId,
    label: t`Link targets`,
    rootThreadId,
    documentId,
  });
  const catalog = catalogOverride !== undefined ? catalogOverride : scopeCatalog;

  const draftLinkRef = draft.identity ? linkKeyOfAttrs(draft.identity.attrs).ref : null;
  const resolution = useLinkResolution(
    editor,
    draft.href ? { ref: draftLinkRef, href: draft.href } : null,
  );
  const existingTarget = draft.href ? classifyLinkTarget(draft.href) : null;
  const existingDocumentId =
    resolution?.state === "document" ? resolution.document.documentId : null;
  const existingFolderId = resolution?.state === "folder" ? resolution.folder.folderId : null;

  const initialQuery = useMemo(() => {
    if (!draft.existing || !draft.href) return "";
    if (existingTarget?.kind === "external") return draft.href;
    if (resolution?.state === "document") return resolution.document.title;
    if (resolution?.state === "folder") return resolution.folder.title;
    return existingTarget ? linkTargetLabel(existingTarget) : draft.href;
  }, [draft.existing, draft.href, existingTarget, resolution]);

  const [text, setText] = useState(draft.text);
  const [query, setQuery] = useState(initialQuery);
  const [queryEdited, setQueryEdited] = useState(false);
  const [filter, setFilter] = useState<InternalFilter>("all");
  // -1 means no row is highlighted yet (so pressing Enter on an empty new-link search
  // never accidentally links alphabetical row 0).
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Sync initialQuery if resolution arrives right after mount while untouched.
  useEffect(() => {
    if (!queryEdited && draft.existing && initialQuery && query !== initialQuery) {
      setQuery(initialQuery);
    }
  }, [draft.existing, initialQuery, query, queryEdited]);

  const fieldId = useId();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const moveCaretToEnd = useRef(false);

  useEffect(() => {
    const input = searchInputRef.current;
    input?.focus();
    if (draft.existing) input?.select();
  }, [draft.existing]);

  useEffect(() => {
    if (!moveCaretToEnd.current) return;
    moveCaretToEnd.current = false;
    const input = searchInputRef.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(query.length, query.length);
  }, [query]);

  const noteFolder = useMemo(() => noteFolderForHolder(holderUri ?? null), [holderUri]);
  const docFolder = useMemo(() => currentFolderForHolder(holderUri ?? null), [holderUri]);

  const effectiveSearch = queryEdited ? query.trim() : "";

  const selectRowRef = useRef<(row: ReferenceTerminalRow) => void>(() => {});
  const driver = useMemo(() => {
    if (!catalog) return null;
    return createReferenceBrowserController({
      catalog: catalog.port,
      openContext: () => {
        const context = catalog.openContext();
        return context ? { ...context, referenceKinds: LINK_REFERENCE_KINDS } : null;
      },
      label: () => catalog.label,
      onCompleteSegment: ({ prefix }) => {
        moveCaretToEnd.current = true;
        setQuery(prefix);
        setQueryEdited(true);
        setActiveIndex(-1);
        setErrorMessage(null);
      },
      onSelect: ({ row }) => selectRowRef.current(row),
    });
  }, [catalog]);

  useEffect(() => {
    if (!driver) return;
    driver.start({
      query: "",
      text: "",
      triggerRange: { from: 0, to: 0 },
      candidates: [],
      anchorRect: () => null,
      requestExit: () => {},
    });
    return () => driver.exit();
  }, [driver]);

  useEffect(() => {
    if (!driver) return;
    driver.update({
      query: effectiveSearch,
      text: effectiveSearch,
      triggerRange: { from: 0, to: effectiveSearch.length },
      candidates: [],
      anchorRect: () => null,
      requestExit: () => {},
    });
  }, [driver, effectiveSearch]);

  const snapshot = useSyncExternalStore(
    driver?.menu.subscribe ?? NO_SUBSCRIPTION,
    () => driver?.menu.snapshot() ?? closedMenu(),
    closedMenu,
  );

  const inFolder = Boolean(snapshot.meta?.inFolder);
  const containerReference = snapshot.meta?.containerReference ?? null;
  const supportsExternalLinks = Boolean(editor.schema.marks.link);
  const externalUrl = useMemo(
    () => (inFolder || !supportsExternalLinks ? null : externalUrlCandidate(query)),
    [inFolder, query, supportsExternalLinks],
  );
  const isTreeLoading = Boolean(snapshot.meta?.incomplete) && snapshot.items.length === 0;
  const loadFailed = Boolean(snapshot.meta?.loadFailed) && snapshot.items.length === 0;
  const onBack = snapshot.meta?.onBack ?? null;

  const filteredEntries = useMemo<IndexedReferenceRow[]>(() => {
    const entries: IndexedReferenceRow[] = [];
    snapshot.items.forEach((row, sourceIndex) => {
      if (row.kind === "link-ahead") return;
      const isNote = isNoteReferenceRow(row);
      if (filter === "notes" && !isNote) return;
      if (filter === "docs" && isNote) return;
      const isCurrent =
        (row.kind === "file" &&
          Boolean(existingDocumentId && row.action.reference.documentId === existingDocumentId)) ||
        (row.kind === "folder-mention" &&
          Boolean(existingFolderId && row.action.reference.folderId === existingFolderId)) ||
        (row.kind === "folder" &&
          Boolean(existingFolderId && row.action.containerId === existingFolderId));
      entries.push({ kind: "reference", row, sourceIndex, isNote, isCurrent });
    });
    return entries;
  }, [snapshot.items, filter, existingDocumentId, existingFolderId]);

  const rowLocations = useMemo(
    () => filteredEntries.map(({ row }) => (inFolder ? [] : rowFolders(row))),
    [filteredEntries, inFolder],
  );
  const rowLocationDepths = useMemo(
    () =>
      locationDepths(
        filteredEntries.map(({ row }) => row),
        rowLocations,
      ),
    [filteredEntries, rowLocations],
  );

  const strippedQuery = query.trim().replace(/^@/, "").replace(/^\/+/, "");
  const createCandidateRaw = queryEdited
    ? inFolder
      ? snapshot.query.trim()
      : strippedQuery
    : draft.existing
      ? ""
      : text.trim();
  const createName = useMemo(
    () => (createCandidateRaw ? linkedDocumentName(createCandidateRaw) : null),
    [createCandidateRaw],
  );

  const noteTargetTree = noteFolder ? trees[noteFolder.scheme].tree : null;
  const docTargetTree = docFolder ? trees[docFolder.scheme].tree : null;

  const canCreateNote = Boolean(
    noteFolder &&
      noteTargetTree &&
      filter !== "docs" &&
      (!createName ||
        !noteTargetTree.findPath(
          `${noteFolder.folderPath}/${normalEntryName("document", createName)}`,
        )),
  );

  const canCreateDoc = Boolean(
    docFolder &&
      docTargetTree &&
      filter !== "notes" &&
      (!createName ||
        !docTargetTree.findPath(
          docFolder.folderPath
            ? `${docFolder.folderPath}/${normalEntryName("document", createName)}`
            : normalEntryName("document", createName),
        )),
  );

  const items = useMemo<PickerItem[]>(() => {
    const list: PickerItem[] = [...filteredEntries];
    if (canCreateNote && createName && noteFolder) {
      list.push({ kind: "create-note", name: createName, folderPath: noteFolder.folderPath });
    }
    if (canCreateDoc && createName && docFolder) {
      list.push({ kind: "create-doc", name: createName, folderPath: docFolder.folderPath });
    }
    return list;
  }, [filteredEntries, canCreateNote, canCreateDoc, createName, noteFolder, docFolder]);

  // Clamp activeIndex if list shrinks; -1 remains -1 ("no row selected").
  const clampedIndex =
    activeIndex < 0 ? -1 : items.length > 0 ? Math.min(activeIndex, items.length - 1) : -1;

  const applyCommit = (
    input: {
      text: string;
      href: string;
      ref?: ReturnType<typeof documentRef> | ReturnType<typeof folderRef>;
      imageCapable?: boolean;
    },
    afterCommit?: () => void,
  ): boolean => {
    const current = readDraft();
    if (!current) {
      setErrorMessage(t`Can't edit link`);
      return false;
    }
    const result = commitLinkDraft(editor, current, input);
    if (result !== "applied") {
      setErrorMessage(result === "invalid" ? t`Invalid link` : t`Can't edit link`);
      return false;
    }
    onClose();
    afterCommit?.();
    return true;
  };

  const commitInternal = (
    ref: ReturnType<typeof documentRef> | ReturnType<typeof folderRef>,
    uri: string,
    targetKind: "document" | "folder",
    fallbackLabel: string,
    afterCommit?: () => void,
    isImageCapable?: boolean,
  ) => {
    applyCommit(
      {
        text: text.trim() || fallbackLabel,
        href: storedHref({ kind: targetKind, uri }, ""),
        ref,
        imageCapable: isImageCapable,
      },
      afterCommit,
    );
  };

  selectRowRef.current = (row) => {
    const fallbackLabel = (row.kind === "file" && row.alias) || row.label;
    if (row.kind === "file") {
      commitInternal(
        documentRef(row.action.reference.documentId),
        row.action.reference.uri,
        "document",
        fallbackLabel,
        undefined,
        row.fileKind === "asset" && imageCapable(row.action.reference.fileType),
      );
    } else {
      commitInternal(
        folderRef(row.action.reference.folderId),
        row.action.reference.uri,
        "folder",
        fallbackLabel,
      );
    }
  };

  const pickReferenceRow = (entry: IndexedReferenceRow) => {
    if (!driver) return;
    driver.menu.choose(entry.sourceIndex);
  };

  const createAndLink = (kind: "note" | "doc", requestedName: string | null) => {
    const folder = kind === "note" ? noteFolder : docFolder;
    if (!folder || !readDraft()) return;
    const name = requestedName || (kind === "note" ? t`Untitled note` : t`Untitled document`);
    const target = { ...folder, name };
    const made = create(target);
    if (!made) {
      notifyFailure({
        key: kind === "note" ? "create-note" : "create-document",
        title: kind === "note" ? t`Couldn't create note` : t`Couldn't create document`,
      });
      return;
    }
    const uri = sourceAddress(folder.scheme, made.path.replace(/^\/+/, "")).normalized;
    commitInternal(documentRef(made.node), uri, "document", name, () => openMade(target, made));
  };

  const commitExternal = (url: string) => {
    applyCommit({ text: text.trim() || url, href: url });
  };

  const commitUnchangedExisting = () => {
    if (!draft.href) {
      setErrorMessage(t`Can't edit link`);
      return;
    }
    const normalized = normalizeLinkHref(draft.href);
    if (!normalized) {
      setErrorMessage(t`Invalid link`);
      return;
    }
    applyCommit({ text: text.trim() || draft.text, href: normalized });
  };

  const activateItem = (item: PickerItem) => {
    if (item.kind === "reference") {
      pickReferenceRow(item);
    } else if (item.kind === "create-note") {
      createAndLink("note", item.name);
    } else {
      createAndLink("doc", item.name);
    }
  };

  const canApply = Boolean(
    externalUrl ||
      clampedIndex >= 0 ||
      (inFolder && containerReference) ||
      (draft.existing && !queryEdited),
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);
    if (externalUrl) {
      commitExternal(externalUrl);
      return;
    }
    // Always honor an explicitly highlighted row (typed search match or arrow-key choice).
    if (clampedIndex >= 0) {
      const highlighted = items[clampedIndex];
      if (highlighted) {
        activateItem(highlighted);
        return;
      }
    }
    if (inFolder && containerReference) {
      commitInternal(
        folderRef(containerReference.folderId),
        containerReference.uri,
        "folder",
        containerReference.label,
      );
      return;
    }
    if (draft.existing && !queryEdited) {
      commitUnchangedExisting();
      return;
    }
    searchInputRef.current?.focus();
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (externalUrl || items.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => (prev < 0 ? 0 : (prev + 1) % items.length));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? items.length - 1 : prev - 1));
    }
  };

  const handleRemove = () => {
    const current = readDraft();
    const result = current ? commitLinkDraft(editor, current, { text, href: "" }) : "refused";
    if (result === "refused") setErrorMessage(t`Can't edit link`);
    else onClose();
  };

  const catalogRows = items.filter(
    (item): item is IndexedReferenceRow => item.kind === "reference",
  );
  const createRows = items.filter(
    (item): item is Extract<PickerItem, { kind: "create-note" | "create-doc" }> =>
      item.kind === "create-note" || item.kind === "create-doc",
  );

  return (
    <form className="flex flex-col gap-2" onSubmit={handleSubmit}>
      {/* Row 1: Compact icon-prefixed Text input */}
      <div className="flex items-center gap-1.5 rounded-md border border-border-subtle bg-paper px-2 focus-within:border-focus">
        <AlignLeft className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <input
          id={`${fieldId}-text`}
          type="text"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setErrorMessage(null);
          }}
          placeholder={t`Text`}
          aria-label={t`Display text`}
          className="h-8 min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
      </div>

      {/* Row 2: Icon-prefixed Search/URL input + Apply button on the same line */}
      <div className="flex items-center gap-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border-subtle bg-paper px-2 focus-within:border-focus">
          {externalUrl ? (
            <Globe className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          ) : (
            <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          )}
          <input
            id={`${fieldId}-search`}
            ref={searchInputRef}
            type="text"
            value={query}
            onChange={(event) => {
              const nextValue = event.target.value;
              setQuery(nextValue);
              setQueryEdited(true);
              setActiveIndex(nextValue.trim() ? 0 : -1);
              setErrorMessage(null);
            }}
            onKeyDown={handleSearchKeyDown}
            placeholder={t`Search or paste a link`}
            aria-label={t`Search or paste a link`}
            className="h-8 min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
        </div>
        <Button type="submit" size="sm" disabled={!canApply} className="h-8 shrink-0 px-3">
          {t`Apply`}
        </Button>
      </div>

      {errorMessage ? <InlineErrorRow message={errorMessage} className="p-0" /> : null}

      {/* External URL mode: clean single external preview row, zero internal clutter */}
      {externalUrl ? (
        <button
          type="button"
          onClick={() => commitExternal(externalUrl)}
          className="flex items-center gap-2 rounded-md bg-ink-fill/70 px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-ink-fill focus-visible:outline-2 focus-visible:outline-focus"
        >
          <Globe className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{externalUrl}</span>
          <ExternalLink className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      ) : (
        <>
          {/* Internal mode: compact filter pills */}
          <div className="flex items-center justify-between gap-2">
            <fieldset
              className="flex items-center gap-1 border-0 p-0"
              aria-label={t`Filter targets`}
            >
              {(
                [
                  { id: "all", label: t`All` },
                  { id: "notes", label: t`Notes` },
                  { id: "docs", label: t`Docs` },
                ] as const
              ).map((tab) => {
                const active = filter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setFilter(tab.id);
                      setActiveIndex(effectiveSearch ? 0 : -1);
                    }}
                    className={cn(
                      "rounded-md px-2 py-0.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-focus",
                      active
                        ? "bg-ink-fill-strong text-foreground"
                        : "text-muted-foreground hover:bg-ink-fill hover:text-foreground",
                    )}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </fieldset>
            {draft.existing ? (
              <button
                type="button"
                onClick={handleRemove}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus"
              >
                <Unlink className="size-3" aria-hidden />
                {t`Remove link`}
              </button>
            ) : null}
          </div>

          {/* Inline scrollable list from the shared @ reference browser */}
          <div className="app-scroll max-h-56 overflow-y-auto pb-1">
            {onBack ? (
              <button
                type="button"
                onClick={onBack}
                className="mb-1 flex w-full items-center gap-1 rounded-md px-2 py-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus"
              >
                <ChevronLeft className="size-3.5 shrink-0" aria-hidden />
                {t`Back`}
              </button>
            ) : null}
            {loadFailed ? (
              <InlineErrorRow message={t`Couldn't load targets.`} className="px-2 py-2" />
            ) : isTreeLoading ? (
              <div className="px-2 py-3 text-xs text-muted-foreground">{t`Loading…`}</div>
            ) : catalogRows.length === 0 ? (
              <div className="px-2 py-3 text-xs text-muted-foreground">
                {effectiveSearch
                  ? t`No matching documents or notes.`
                  : filter === "notes"
                    ? t`No notes yet.`
                    : t`No documents yet.`}
              </div>
            ) : (
              <div
                className="flex flex-col gap-0.5"
                role="listbox"
                aria-label={t`Matching targets`}
              >
                {catalogRows.map((item, idx) => {
                  const { row } = item;
                  const Icon = row.kind === "file" ? (item.isNote ? StickyNote : FileText) : Folder;
                  const opensContainer = row.kind !== "file" && row.kind !== "folder-mention";
                  const subtitle = locationLabel(rowLocations[idx], rowLocationDepths[idx]);
                  const highlighted = idx === clampedIndex;
                  return (
                    <button
                      key={row.rowId}
                      type="button"
                      role="option"
                      aria-selected={highlighted}
                      onMouseMove={() => setActiveIndex(idx)}
                      onClick={() => pickReferenceRow(item)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-focus",
                        highlighted ? "bg-ink-fill text-foreground" : "hover:bg-ink-fill/70",
                      )}
                    >
                      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-xs font-medium text-foreground">
                          {row.kind === "folder-mention" ? (
                            t`Link to ${row.label}`
                          ) : row.kind === "file" && row.alias ? (
                            <span className="flex min-w-0 items-baseline gap-1.5">
                              <span className="min-w-0 shrink truncate">{row.alias}</span>
                              <span className="min-w-0 max-w-[50%] shrink-0 font-normal text-muted-foreground">
                                <EntryName name={row.label} suffix={row.suffix} truncate />
                              </span>
                            </span>
                          ) : (
                            <EntryName
                              name={row.label}
                              suffix={"suffix" in row ? row.suffix : undefined}
                              truncate
                            />
                          )}
                        </span>
                        {subtitle ? (
                          <span className="truncate text-[11px] text-muted-foreground">
                            {subtitle}
                          </span>
                        ) : null}
                      </span>
                      {item.isCurrent ? (
                        <span className="shrink-0 rounded bg-ink-fill-strong px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {t`Current`}
                        </span>
                      ) : opensContainer ? (
                        <ChevronRight
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Persistent bottom footer bar for creating new note/document targets */}
          {canCreateNote || canCreateDoc ? (
            <div className="flex flex-col gap-0.5 border-t border-border-subtle pt-1.5">
              {createRows.length > 0 ? (
                createRows.map((item, offset) => {
                  const idx = catalogRows.length + offset;
                  const highlighted = idx === clampedIndex;
                  const isNote = item.kind === "create-note";
                  return (
                    <button
                      key={item.kind}
                      type="button"
                      onMouseMove={() => setActiveIndex(idx)}
                      onClick={() => activateItem(item)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-focus",
                        highlighted ? "bg-ink-fill text-foreground" : "hover:bg-ink-fill/70",
                      )}
                    >
                      <FilePlus className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {isNote ? t`Create note “${item.name}”` : t`Create document “${item.name}”`}
                      </span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {isNote ? t`Note` : item.folderPath || t`Space`}
                      </span>
                    </button>
                  );
                })
              ) : (
                <div className="flex items-center gap-1">
                  {canCreateNote ? (
                    <button
                      type="button"
                      onClick={() => createAndLink("note", null)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus"
                    >
                      <StickyNote className="size-3.5 shrink-0" aria-hidden />
                      {t`New note`}
                    </button>
                  ) : null}
                  {canCreateDoc ? (
                    <button
                      type="button"
                      onClick={() => createAndLink("doc", null)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus"
                    >
                      <FilePlus className="size-3.5 shrink-0" aria-hidden />
                      {t`New document`}
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}
        </>
      )}

      {/* When editing an external link, still offer Remove link in the footer */}
      {externalUrl && draft.existing ? (
        <div className="flex items-center border-t border-border-subtle pt-1.5">
          <button
            type="button"
            onClick={handleRemove}
            className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus"
          >
            <Unlink className="size-3" aria-hidden />
            {t`Remove link`}
          </button>
        </div>
      ) : null}
    </form>
  );
}
