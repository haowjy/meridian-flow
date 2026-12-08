import { t } from "@lingui/core/macro";
import { documentRef, storedHref } from "@meridian/contracts";
import { classifyDocumentKind, searchableProsePath } from "@meridian/contracts/address";
import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import { sourceAddress } from "@meridian/contracts/protocol";
import type { Editor } from "@tiptap/core";
import {
  AlignLeft,
  ExternalLink,
  FilePlus,
  FileText,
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
import type { TreeFile } from "@/core/project-tree/tree-view";
import { EditorPopover, useHeldAnchor } from "@/features/editor/chrome";
import {
  currentFolderForHolder,
  noteFolderForHolder,
} from "@/features/editor/comments/selection-range";
import { useEditorScope } from "@/features/editor/editor-scope";
import { useCreateLinkedDocument } from "@/features/links/use-create-linked-document";
import { useOpenCreatedDocument } from "@/features/project/review-launch";
import { cn } from "@/lib/utils";

import { useEditorLinkDestination } from "./ProjectLinkRuntime";
import { useLinkResolution } from "./useLinkResolution";

type InternalFilter = "all" | "notes" | "docs";

type PickerItem =
  | { kind: "file"; file: TreeFile; isNote: boolean; folder: string; isCurrent: boolean }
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

  const draftLinkRef = draft.identity ? linkKeyOfMark(draft.identity.attrs).ref : null;
  const resolution = useLinkResolution(
    editor,
    draft.href ? { ref: draftLinkRef, href: draft.href } : null,
  );
  const existingTarget = draft.href ? classifyLinkTarget(draft.href) : null;
  const existingDocumentId =
    resolution?.state === "document" ? resolution.document.documentId : null;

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
  const [activeIndex, setActiveIndex] = useState(0);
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

  const allFiles = useMemo(() => {
    const files = spaceTree?.files() ?? [];
    return files
      .filter((file) => {
        if (!file.editable || file.schemaType !== "document") return false;
        const kind = classifyDocumentKind(file.path);
        if (kind === "comment") return false;
        return kind === "note" || searchableProsePath(file.path);
      })
      .map((file) => {
        const isNote = classifyDocumentKind(file.path) === "note";
        const slash = file.path.lastIndexOf("/");
        const folder = slash > 0 ? file.path.slice(0, slash).replace(/^\/+/, "") : "";
        return {
          file,
          isNote,
          folder,
          isCurrent: Boolean(existingDocumentId && file.documentId === existingDocumentId),
        };
      })
      .sort((left, right) => {
        if (left.isCurrent !== right.isCurrent) return left.isCurrent ? -1 : 1;
        return left.file.name.localeCompare(right.file.name);
      });
  }, [spaceTree, existingDocumentId]);

  const effectiveSearch = queryEdited ? query.trim().toLocaleLowerCase() : "";

  const filteredFiles = useMemo(() => {
    return allFiles.filter((item) => {
      if (filter === "notes" && !item.isNote) return false;
      if (filter === "docs" && item.isNote) return false;
      if (!effectiveSearch) return true;
      return (
        item.file.name.toLocaleLowerCase().includes(effectiveSearch) ||
        item.file.path.toLocaleLowerCase().includes(effectiveSearch)
      );
    });
  }, [allFiles, filter, effectiveSearch]);

  const createCandidateRaw = queryEdited ? query.trim() : draft.existing ? "" : text.trim();
  const createName = useMemo(
    () => (createCandidateRaw ? linkedDocumentName(createCandidateRaw) : null),
    [createCandidateRaw],
  );

  const noteTargetTree = noteFolder ? trees[noteFolder.scheme].tree : null;
  const docTargetTree = docFolder ? trees[docFolder.scheme].tree : null;

  const canCreateNote = Boolean(
    createName &&
      noteFolder &&
      noteTargetTree &&
      filter !== "docs" &&
      !noteTargetTree.findPath(
        `${noteFolder.folderPath}/${normalEntryName("document", createName)}`,
      ),
  );

  const canCreateDoc = Boolean(
    createName &&
      docFolder &&
      docTargetTree &&
      filter !== "notes" &&
      !docTargetTree.findPath(
        docFolder.folderPath
          ? `${docFolder.folderPath}/${normalEntryName("document", createName)}`
          : normalEntryName("document", createName),
      ),
  );

  const items = useMemo<PickerItem[]>(() => {
    const list: PickerItem[] = filteredFiles.map((entry) => ({
      kind: "file",
      ...entry,
    }));
    if (canCreateNote && createName && noteFolder) {
      list.push({ kind: "create-note", name: createName, folderPath: noteFolder.folderPath });
    }
    if (canCreateDoc && createName && docFolder) {
      list.push({ kind: "create-doc", name: createName, folderPath: docFolder.folderPath });
    }
    return list;
  }, [filteredFiles, canCreateNote, canCreateDoc, createName, noteFolder, docFolder]);

  // Clamp activeIndex whenever items change.
  const clampedIndex = items.length > 0 ? Math.min(activeIndex, items.length - 1) : 0;

  const commitInternal = (
    documentId: string,
    uri: string,
    fallbackLabel: string,
    afterCommit?: () => void,
  ) => {
    const current = readDraft();
    if (!current) {
      setErrorMessage(t`Can't edit link`);
      return;
    }
    const href = storedHref({ kind: "document", uri }, "");
    const result = commitLinkDraft(editor, current, {
      text: text.trim() || fallbackLabel,
      href,
      ref: documentRef(documentId),
    });
    if (result !== "applied") {
      setErrorMessage(result === "invalid" ? t`Invalid link` : t`Can't edit link`);
      return;
    }
    onClose();
    afterCommit?.();
  };

  const pickFile = (file: TreeFile) => {
    commitInternal(file.documentId, file.uri, file.name);
  };

  const createAndLink = (kind: "note" | "doc", name: string) => {
    const folder = kind === "note" ? noteFolder : docFolder;
    if (!folder || !readDraft()) return;
    const made = create({ ...folder, name });
    if (!made) {
      notifyFailure({
        key: kind === "note" ? "create-note" : "create-document",
        title: kind === "note" ? t`Couldn't create note` : t`Couldn't create document`,
      });
      return;
    }
    const uri = sourceAddress(folder.scheme, made.path.replace(/^\/+/, "")).normalized;
    commitInternal(made.node, uri, name, () => {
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
    if (item.kind === "file") {
      pickFile(item.file);
    } else if (item.kind === "create-note") {
      createAndLink("note", item.name);
    } else {
      createAndLink("doc", item.name);
    }
  };

  const canApply = Boolean(
    externalUrl || (draft.existing && !queryEdited) || (!externalUrl && items.length > 0),
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);
    if (externalUrl) {
      commitExternal(externalUrl);
      return;
    }
    if (draft.existing && !queryEdited) {
      commitUnchangedExisting();
      return;
    }
    const highlighted = items[clampedIndex];
    if (highlighted) {
      activateItem(highlighted);
      return;
    }
    const normalized = normalizeLinkHref(query.trim());
    if (normalized) {
      const current = readDraft();
      const result = current
        ? commitLinkDraft(editor, current, {
            text: text.trim() || query.trim(),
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
      setActiveIndex((prev) => (prev + 1) % items.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
    }
  };

  const handleRemove = () => {
    const current = readDraft();
    const result = current ? commitLinkDraft(editor, current, { text, href: "" }) : "refused";
    if (result === "refused") setErrorMessage(t`Can't edit link`);
    else onClose();
  };

  const fileRows = items.filter(
    (item): item is Extract<PickerItem, { kind: "file" }> => item.kind === "file",
  );
  const createRows = items.filter(
    (item): item is Extract<PickerItem, { kind: "create-note" | "create-doc" }> =>
      item.kind !== "file",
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
              setQuery(event.target.value);
              setQueryEdited(true);
              setActiveIndex(0);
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
            <div className="flex items-center gap-1" role="tablist" aria-label={t`Filter targets`}>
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
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setFilter(tab.id);
                      setActiveIndex(0);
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
            </div>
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

          {/* Inline scrollable list of matching Space docs/notes */}
          <div className="app-scroll max-h-52 overflow-y-auto">
            {isTreeLoading ? (
              <div className="px-2 py-3 text-xs text-muted-foreground">{t`Loading…`}</div>
            ) : fileRows.length === 0 ? (
              <div className="px-2 py-3 text-xs text-muted-foreground">
                {effectiveSearch
                  ? t`No matching documents or notes.`
                  : filter === "notes"
                    ? t`No notes yet.`
                    : t`No documents yet.`}
              </div>
            ) : (
              <ul className="flex flex-col gap-0.5" aria-label={t`Matching targets`}>
                {fileRows.map((item, idx) => {
                  const Icon = item.isNote ? StickyNote : FileText;
                  const highlighted = idx === clampedIndex;
                  return (
                    <li key={item.file.documentId}>
                      <button
                        type="button"
                        aria-current={highlighted || undefined}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => pickFile(item.file)}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-focus",
                          highlighted ? "bg-ink-fill text-foreground" : "hover:bg-ink-fill/70",
                        )}
                      >
                        <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-xs font-medium text-foreground">
                            {item.file.name}
                          </span>
                          {item.folder ? (
                            <span className="truncate text-[11px] text-muted-foreground">
                              {item.folder}
                            </span>
                          ) : null}
                        </span>
                        {item.isCurrent ? (
                          <span className="shrink-0 rounded bg-ink-fill-strong px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                            {t`Current`}
                          </span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Bottom footer bar for creating new targets */}
          {createRows.length > 0 ? (
            <div className="flex flex-col gap-0.5 border-t border-border-subtle pt-1.5">
              {createRows.map((item, offset) => {
                const idx = fileRows.length + offset;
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
                      {item.folderPath || t`Space`}
                    </span>
                  </button>
                );
              })}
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
