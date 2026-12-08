import { t } from "@lingui/core/macro";
import { documentRef, folderRef, storedHref } from "@meridian/contracts";
import {
  classifyDocumentKind,
  hiddenEntry,
  parseToolAddress,
  searchableProsePath,
} from "@meridian/contracts/address";
import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import { sourceAddress } from "@meridian/contracts/protocol";
import type { Editor } from "@tiptap/core";
import {
  AlignLeft,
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
} from "react";

import { useProjectTrees } from "@/client/query/useProjectTrees";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import {
  classifyLinkTarget,
  commitLinkDraft,
  type LinkDraft,
  type LinkFormRequest,
  type LinkSurface,
  linkedDocumentName,
  linkInputStepsAsideFromReferences,
  linkKeyOfMark,
  linkTargetLabel,
  mapLinkDraft,
  normalizeLinkHref,
  resolveLinkDraft,
} from "@/core/editor/links";
import { draftTreeVersion, LIVE_VERSION } from "@/core/project-tree/tree-version";
import type { TreeDirectory, TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { EditorPopover, useHeldAnchor } from "@/features/editor/chrome";
import {
  currentFolderForHolder,
  noteFolderForHolder,
} from "@/features/editor/comments/selection-range";
import { useEditorScope } from "@/features/editor/editor-scope";
import { useCreateLinkedDocument } from "@/features/links/use-create-linked-document";
import { useOpenCreatedDocument } from "@/features/project/review-launch";
import { schemeLabel } from "@/lib/context-area";
import { cn } from "@/lib/utils";

import { useEditorLinkDestination } from "./ProjectLinkRuntime";
import { useLinkResolution } from "./useLinkResolution";

type InternalFilter = "all" | "notes" | "docs";

type CatalogEntry =
  | {
      kind: "file";
      key: string;
      file: TreeFile;
      name: string;
      searchPath: string;
      subtitle: string;
      isNote: boolean;
      isCurrent: boolean;
    }
  | {
      kind: "folder";
      key: string;
      folder: TreeDirectory;
      name: string;
      searchPath: string;
      subtitle: string;
      isNote: false;
      isCurrent: boolean;
    };

type PickerItem =
  | CatalogEntry
  | { kind: "create-note"; name: string; folderPath: string }
  | { kind: "create-doc"; name: string; folderPath: string };

const DOMAIN_LIKE_URL = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:[/?#].*)?$/i;

function externalUrlCandidate(raw: string): string | null {
  const value = raw.trim();
  if (!value || /\s/.test(value)) return null;
  if (/\.mdx?(?:$|[?#])/i.test(value)) return null;

  if (linkInputStepsAsideFromReferences(value)) {
    const normalized = normalizeLinkHref(value);
    if (!normalized) return null;
    const classified = classifyLinkTarget(normalized);
    return classified?.kind === "external" ? classified.url : null;
  }

  if (DOMAIN_LIKE_URL.test(value)) {
    const normalized = normalizeLinkHref(value);
    if (!normalized) return null;
    const classified = classifyLinkTarget(normalized);
    return classified?.kind === "external" ? classified.url : null;
  }

  return null;
}

function collectVisibleFolders(tree: TreeView): TreeDirectory[] {
  const result: TreeDirectory[] = [];
  const queue: TreeDirectory[] = [tree.root];
  while (queue.length > 0) {
    const dir = queue.shift();
    if (!dir) continue;
    for (const child of tree.children(dir.entryId)) {
      if (child.kind !== "dir") continue;
      if (hiddenEntry(child.path)) continue;
      result.push(child);
      queue.push(child);
    }
  }
  return result;
}

function formatPickerSubtitle(
  area: string | null,
  path: string,
  kind: "note" | "doc" | "folder",
): string {
  const slash = path.lastIndexOf("/");
  const folder = slash > 0 ? path.slice(0, slash).replace(/^\/+/, "") : "";

  if (kind === "note") {
    const contextParent = folder.replace(/(^|\/)\.context(\/.*)?$/, "").replace(/^\/+|\/+$/g, "");
    const host = [area, contextParent].filter(Boolean).join("/");
    return host ? t`Note · ${host}` : t`Note`;
  }

  if (kind === "folder") {
    const host = [area, folder].filter(Boolean).join("/");
    return host || t`Folder`;
  }

  return [area, folder].filter(Boolean).join("/");
}

export function LinkForm({
  editor,
  surface,
  form,
}: {
  editor: Editor;
  surface: LinkSurface;
  form: LinkFormRequest;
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
      />
    </EditorPopover>
  );
}

function UnifiedLinkPicker({
  editor,
  draft,
  readDraft,
  onClose,
}: {
  editor: Editor;
  draft: LinkDraft;
  readDraft: () => LinkDraft | null;
  onClose: () => void;
}) {
  const { projectId, draftId, holderUri } = useEditorScope();
  const open = useEditorLinkDestination();
  const openCreated = useOpenCreatedDocument(draftId);
  const version = draftId ? draftTreeVersion(draftId) : LIVE_VERSION;
  const { create, trees } = useCreateLinkedDocument(projectId, version);
  const allTrees = useProjectTrees(projectId ?? "", { version });

  const draftLinkRef = draft.identity ? linkKeyOfMark(draft.identity.attrs).ref : null;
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

  useEffect(() => {
    const input = searchInputRef.current;
    input?.focus();
    if (draft.existing) input?.select();
  }, [draft.existing]);

  const externalUrl = useMemo(() => externalUrlCandidate(query), [query]);

  const noteFolder = useMemo(() => noteFolderForHolder(holderUri ?? null), [holderUri]);
  const docFolder = useMemo(() => currentFolderForHolder(holderUri ?? null), [holderUri]);

  const spaceTree = trees.space.tree;
  const isTreeLoading = Boolean(projectId) && !spaceTree && !trees.space.isError;

  // Build the full target catalog across the Space, mounted Spaces, Work scratch, and Personal Space
  // — including documents, notes, and folders — so Ctrl+K reaches everything `@` can reach.
  const allEntries = useMemo<CatalogEntry[]>(() => {
    const entries: CatalogEntry[] = [];
    for (const source of allTrees.sources) {
      const tree = allTrees.tree(source.id);
      if (!tree) continue;
      const mount = parseToolAddress(tree.root.uri)?.mount;
      const isCurrentSpace = source.scheme === "space" && mount?.kind !== "mount";
      const area = isCurrentSpace
        ? null
        : mount?.kind === "mount"
          ? mount.alias
          : schemeLabel(source.scheme);

      for (const file of tree.files()) {
        if (!file.editable || file.schemaType !== "document") continue;
        const kind = classifyDocumentKind(file.path);
        if (kind === "comment") continue;
        if (kind !== "note" && !searchableProsePath(file.path)) continue;
        const isNote = kind === "note";
        entries.push({
          kind: "file",
          key: `file:${file.documentId}`,
          file,
          name: file.name,
          searchPath: [area, file.path].filter(Boolean).join("/"),
          subtitle: formatPickerSubtitle(area, file.path, isNote ? "note" : "doc"),
          isNote,
          isCurrent: Boolean(existingDocumentId && file.documentId === existingDocumentId),
        });
      }

      for (const folder of collectVisibleFolders(tree)) {
        entries.push({
          kind: "folder",
          key: `folder:${source.id}:${folder.entryId}`,
          folder,
          name: folder.name,
          searchPath: [area, folder.path].filter(Boolean).join("/"),
          subtitle: formatPickerSubtitle(area, folder.path, "folder"),
          isNote: false,
          isCurrent: Boolean(existingFolderId && folder.entryId === existingFolderId),
        });
      }
    }

    return entries.sort((left, right) => {
      if (left.isCurrent !== right.isCurrent) return left.isCurrent ? -1 : 1;
      return left.name.localeCompare(right.name);
    });
  }, [allTrees, existingDocumentId, existingFolderId]);

  const effectiveSearch = queryEdited ? query.trim().toLocaleLowerCase() : "";

  const filteredEntries = useMemo(() => {
    return allEntries.filter((item) => {
      if (filter === "notes" && !item.isNote) return false;
      if (filter === "docs" && item.isNote) return false;
      if (!effectiveSearch) return true;
      return (
        item.name.toLocaleLowerCase().includes(effectiveSearch) ||
        item.searchPath.toLocaleLowerCase().includes(effectiveSearch) ||
        item.subtitle.toLocaleLowerCase().includes(effectiveSearch)
      );
    });
  }, [allEntries, filter, effectiveSearch]);

  const createCandidateRaw = queryEdited ? query.trim() : draft.existing ? "" : text.trim();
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

  const commitInternal = (
    ref: ReturnType<typeof documentRef> | ReturnType<typeof folderRef>,
    uri: string,
    targetKind: "document" | "folder",
    fallbackLabel: string,
    afterCommit?: () => void,
  ) => {
    const current = readDraft();
    if (!current) {
      setErrorMessage(t`Can't edit link`);
      return;
    }
    const href = storedHref({ kind: targetKind, uri }, "");
    const result = commitLinkDraft(editor, current, {
      text: text.trim() || fallbackLabel,
      href,
      ref,
    });
    if (result !== "applied") {
      setErrorMessage(result === "invalid" ? t`Invalid link` : t`Can't edit link`);
      return;
    }
    onClose();
    afterCommit?.();
  };

  const pickEntry = (entry: CatalogEntry) => {
    if (entry.kind === "file") {
      commitInternal(documentRef(entry.file.documentId), entry.file.uri, "document", entry.name);
    } else {
      commitInternal(folderRef(entry.folder.entryId), entry.folder.uri, "folder", entry.name);
    }
  };

  const createAndLink = (kind: "note" | "doc", requestedName: string | null) => {
    const folder = kind === "note" ? noteFolder : docFolder;
    if (!folder || !readDraft()) return;
    const name = requestedName || (kind === "note" ? t`Untitled note` : t`Untitled document`);
    const made = create({ ...folder, name });
    if (!made) {
      notifyFailure({
        key: kind === "note" ? "create-note" : "create-document",
        title: kind === "note" ? t`Couldn't create note` : t`Couldn't create document`,
      });
      return;
    }
    const uri = sourceAddress(folder.scheme, made.path.replace(/^\/+/, "")).normalized;
    commitInternal(documentRef(made.node), uri, "document", name, () => {
      void openCreated(
        {
          documentId: made.node,
          contextLocation: { scheme: folder.scheme, path: made.path },
          documentName: name,
        },
        async () => {
          await open({ documentId: made.node, focus: true });
        },
      );
    });
  };

  const commitExternal = (url: string) => {
    const current = readDraft();
    if (!current) {
      setErrorMessage(t`Can't edit link`);
      return;
    }
    const result = commitLinkDraft(editor, current, {
      text: text.trim() || url,
      href: url,
    });
    if (result !== "applied") {
      setErrorMessage(result === "invalid" ? t`Invalid link` : t`Can't edit link`);
      return;
    }
    onClose();
  };

  const commitUnchangedExisting = () => {
    const current = readDraft();
    if (!current || !draft.href) {
      setErrorMessage(t`Can't edit link`);
      return;
    }
    const normalized = normalizeLinkHref(draft.href);
    if (!normalized) {
      setErrorMessage(t`Invalid link`);
      return;
    }
    const result = commitLinkDraft(editor, current, {
      text: text.trim() || draft.text,
      href: normalized,
    });
    if (result !== "applied") {
      setErrorMessage(result === "invalid" ? t`Invalid link` : t`Can't edit link`);
      return;
    }
    onClose();
  };

  const activateItem = (item: PickerItem) => {
    if (item.kind === "file" || item.kind === "folder") {
      pickEntry(item);
    } else if (item.kind === "create-note") {
      createAndLink("note", item.name);
    } else {
      createAndLink("doc", item.name);
    }
  };

  const canApply = Boolean(
    externalUrl ||
      clampedIndex >= 0 ||
      (draft.existing && !queryEdited) ||
      Boolean(queryEdited && query.trim()),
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
    if (draft.existing && !queryEdited) {
      commitUnchangedExisting();
      return;
    }
    const trimmed = query.trim();
    if (!trimmed) {
      searchInputRef.current?.focus();
      return;
    }
    const normalized = normalizeLinkHref(trimmed);
    if (normalized) {
      const current = readDraft();
      const result = current
        ? commitLinkDraft(editor, current, {
            text: text.trim() || trimmed,
            href: normalized,
          })
        : "refused";
      if (result === "applied") {
        onClose();
        return;
      }
    }
    setErrorMessage(t`Invalid link`);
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
    (item): item is CatalogEntry => item.kind === "file" || item.kind === "folder",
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

          {/* Inline scrollable list of matching Space docs, notes, folders, scratch & mounts */}
          <div className="app-scroll max-h-56 overflow-y-auto pb-1">
            {isTreeLoading ? (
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
                  const Icon =
                    item.kind === "folder" ? Folder : item.isNote ? StickyNote : FileText;
                  const highlighted = idx === clampedIndex;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="option"
                      aria-selected={highlighted}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => pickEntry(item)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-focus",
                        highlighted ? "bg-ink-fill text-foreground" : "hover:bg-ink-fill/70",
                      )}
                    >
                      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-xs font-medium text-foreground">
                          {item.name}
                        </span>
                        {item.subtitle ? (
                          <span className="truncate text-[11px] text-muted-foreground">
                            {item.subtitle}
                          </span>
                        ) : null}
                      </span>
                      {item.isCurrent ? (
                        <span className="shrink-0 rounded bg-ink-fill-strong px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {t`Current`}
                        </span>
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
                      onMouseEnter={() => setActiveIndex(idx)}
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
