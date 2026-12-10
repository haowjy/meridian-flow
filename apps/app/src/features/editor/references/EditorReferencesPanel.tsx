import { t } from "@lingui/core/macro";
import type { Editor } from "@tiptap/core";
import {
  ArrowUpRight,
  ExternalLink,
  FilePlus,
  FileQuestion,
  FileText,
  Folder,
  Globe,
  ListFilter,
  StickyNote,
} from "lucide-react";
import { Fragment, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { followLinkFrom } from "@/core/editor/links";
import type { TreeVersion } from "@/core/project-tree/tree-version";
import { measureRightColumn, type RightColumnGeometry } from "@/features/editor/editor-column";
import { useEditorScope } from "@/features/editor/editor-scope";
import {
  DocumentPreview,
  DocumentPreviewSnippet,
} from "@/features/editor/surfaces/link/DocumentPreviewContent";
import { resolveMissingLinkCreation } from "@/features/editor/surfaces/link/link-location";
import { useCreateAndOpenDocument } from "@/features/editor/surfaces/link/useCreateAndOpenDocument";
import { cn } from "@/lib/utils";

import {
  type ChapterReferenceItem,
  type ChapterReferencesCounts,
  findReferenceOccurrences,
} from "./useChapterReferences";

type ReferencesFilter = "all" | "notes" | "docs" | "external" | "missing";

export function EditorReferencesPanel({
  editor,
  scrollRef,
  references,
  counts,
}: {
  editor: Editor;
  scrollRef: RefObject<HTMLDivElement | null>;
  references: readonly ChapterReferenceItem[];
  counts: ChapterReferencesCounts;
}) {
  const { projectId, draftId, holderUri } = useEditorScope();
  const { createAndOpen, version } = useCreateAndOpenDocument(projectId, draftId);

  const [filter, setFilter] = useState<ReferencesFilter>("all");
  const [activeLocate, setActiveLocate] = useState<{ key: string; index: number } | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const geometry = useRightColumnGeometry(editor, scrollRef);

  // Collapse the expanded reference card when clicking outside the panel or pressing Escape.
  useEffect(() => {
    if (!activeLocate) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (panelRef.current?.contains(event.target as Node)) return;
      setActiveLocate(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setActiveLocate(null);
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [activeLocate]);

  // If the active filter's count drops to 0 (for filters that hide at zero), fall back to "all".
  const effectiveFilter: ReferencesFilter =
    filter !== "all" && filter !== "notes" && counts[filter] === 0 ? "all" : filter;

  const filteredReferences = references.filter((item) => {
    if (effectiveFilter === "all") return true;
    if (effectiveFilter === "notes") return item.kind === "note";
    if (effectiveFilter === "docs") return item.kind === "doc";
    if (effectiveFilter === "external") return item.kind === "external";
    return item.kind === "missing";
  });

  const orderedReferences =
    effectiveFilter === "all"
      ? [
          ...filteredReferences.filter((item) => item.kind !== "external"),
          ...filteredReferences.filter((item) => item.kind === "external"),
        ]
      : filteredReferences;
  const firstExternalIndex =
    effectiveFilter === "all"
      ? orderedReferences.findIndex((item) => item.kind === "external")
      : -1;

  const creationFor = (item: ChapterReferenceItem) =>
    item.resolution?.state === "missing" ? resolveMissingLinkCreation(item.href, holderUri) : null;

  const handleOpenRow = (item: ChapterReferenceItem) => {
    const creation = creationFor(item);
    if (creation && createAndOpen(creation)) return;
    followLinkFrom(editor, { ref: item.ref, href: item.href });
  };

  const handleLocate = (item: ChapterReferenceItem) => {
    if (editor.isDestroyed) return;
    const liveOccurrences = findReferenceOccurrences(editor, item.key);
    if (liveOccurrences.length === 0) {
      setActiveLocate({ key: item.key, index: 0 });
      return;
    }
    const nextIndex =
      activeLocate?.key === item.key ? (activeLocate.index + 1) % liveOccurrences.length : 0;
    setActiveLocate({ key: item.key, index: nextIndex });
    const occurrence = liveOccurrences[nextIndex];
    if (!occurrence) return;

    const docSize = editor.state.doc.content.size;
    const from = Math.max(0, Math.min(occurrence.from, docSize));
    const to = Math.max(from, Math.min(occurrence.to, docSize));
    editor.chain().focus().setTextSelection({ from, to }).run();

    const domAt = editor.view.domAtPos(Math.min(from + 1, docSize));
    const el = domAt.node instanceof Element ? domAt.node : domAt.node.parentElement;
    const anchor = el?.closest("a") ?? el;
    if (anchor) {
      anchor.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    } else {
      editor.commands.scrollIntoView();
    }
  };

  if (geometry.proseRight <= 0) return null;

  const filterOptions: Array<{ id: ReferencesFilter; label: string; count: number }> = [
    { id: "all", label: t`All`, count: counts.all },
    { id: "notes", label: t`Notes`, count: counts.notes },
  ];
  if (counts.docs > 0) filterOptions.push({ id: "docs", label: t`Docs`, count: counts.docs });
  if (counts.external > 0)
    filterOptions.push({ id: "external", label: t`External`, count: counts.external });
  if (counts.missing > 0)
    filterOptions.push({ id: "missing", label: t`Missing`, count: counts.missing });

  const activeFilterOption = filterOptions.find((opt) => opt.id === effectiveFilter);
  const activeFilterLabel = activeFilterOption?.label ?? t`All`;

  return (
    <div className="pointer-events-none sticky top-0 z-20 h-0 overflow-visible">
      <aside
        ref={panelRef}
        aria-label={t`References in this chapter`}
        style={{ left: geometry.left, width: geometry.width, height: "100cqh" }}
        className="pointer-events-auto absolute top-0 flex flex-col pt-3 pb-12"
      >
        {/* Header + filter dropdown (matches ChapterCommentsSection) */}
        <div className="flex min-h-6 shrink-0 items-center justify-between gap-2 pb-2">
          <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <span className="truncate">{t`References`}</span>
            {effectiveFilter !== "all" ? (
              <span className="truncate text-[11px] font-normal text-foreground/80">
                · {activeFilterLabel}
              </span>
            ) : null}
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                size="xs"
                className={cn(effectiveFilter !== "all" && "bg-ink-fill text-foreground")}
                label={t`Filter references: ${activeFilterLabel}`}
              >
                <ListFilter className="size-3.5" aria-hidden />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-36">
              {filterOptions.map((option) => (
                <DropdownMenuItem
                  key={option.id}
                  selected={effectiveFilter === option.id}
                  note={option.count}
                  onSelect={() => setFilter(option.id)}
                >
                  {option.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Full-height scrollable inline reference cards */}
        <div className="app-scroll min-h-0 flex-1 overflow-y-auto pr-0.5">
          {references.length === 0 ? (
            <div className="px-1.5 py-6 text-xs text-muted-foreground">
              <p className="font-medium text-foreground/80">{t`No references in this chapter`}</p>
              <p className="mt-1 leading-relaxed">
                {t`Reference a note, document, or web link from the toolbar or by typing @.`}
              </p>
            </div>
          ) : filteredReferences.length === 0 ? (
            <div className="px-1.5 py-6 text-xs text-muted-foreground">
              {effectiveFilter === "notes"
                ? t`No referenced notes in this chapter.`
                : t`No matching references.`}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {orderedReferences.map((item, index) => (
                <Fragment key={item.key}>
                  {index === firstExternalIndex && firstExternalIndex > 0 ? (
                    <div className="px-1 pt-2 pb-0.5 text-[11px] font-medium text-muted-foreground">
                      {t`External`}
                    </div>
                  ) : null}
                  <ReferencePanelCard
                    projectId={projectId}
                    version={version}
                    item={item}
                    canCreate={creationFor(item) !== null}
                    active={activeLocate?.key === item.key}
                    activeOccurrenceIndex={
                      activeLocate?.key === item.key ? activeLocate.index : null
                    }
                    onOpen={() => handleOpenRow(item)}
                    onLocate={() => handleLocate(item)}
                  />
                </Fragment>
              ))}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

function ReferencePanelCard({
  projectId,
  version,
  item,
  canCreate,
  active,
  activeOccurrenceIndex,
  onOpen,
  onLocate,
}: {
  projectId: string | null;
  version: TreeVersion;
  item: ChapterReferenceItem;
  canCreate: boolean;
  active: boolean;
  activeOccurrenceIndex: number | null;
  onOpen: () => void;
  onLocate: () => void;
}) {
  const Icon =
    item.kind === "external"
      ? Globe
      : item.kind === "missing"
        ? FileQuestion
        : item.isFolder
          ? Folder
          : item.kind === "note"
            ? StickyNote
            : FileText;

  const isDocument = item.resolution?.state === "document" && Boolean(item.documentId);
  const openActionLabel = canCreate
    ? t`Create document`
    : item.kind === "external"
      ? t`Open external link`
      : t`Open document`;
  const locateLabel =
    item.occurrenceCount > 1
      ? t`Locate next occurrence of ${item.title} in chapter`
      : t`Locate ${item.title} in chapter`;

  return (
    <div
      data-links-panel-row={item.kind}
      data-active={active ? "true" : undefined}
      className={cn(
        "relative flex flex-col gap-1.5 rounded-lg border p-3 transition-colors",
        item.kind === "missing"
          ? active
            ? "border-dashed border-foreground/30 bg-card/60 shadow-float"
            : "border-dashed border-border-subtle bg-transparent hover:border-border"
          : active
            ? "border-foreground/25 bg-card shadow-float"
            : "border-border-subtle bg-card hover:border-border",
      )}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onLocate}
          aria-label={locateLabel}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded text-left focus-visible:outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-focus"
        >
          <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate text-xs leading-snug font-medium text-foreground">
            {item.title}
          </span>
        </button>

        <div className="relative z-10 flex shrink-0 items-center gap-1">
          {active && item.occurrenceCount > 1 && activeOccurrenceIndex !== null ? (
            <span className="pointer-events-none text-[11px] tabular-nums text-muted-foreground">
              {t`${Math.min(activeOccurrenceIndex + 1, item.occurrenceCount)} of ${item.occurrenceCount}`}
            </span>
          ) : null}
          <IconButton
            size="xs"
            variant="ghost"
            label={openActionLabel}
            onClick={onOpen}
            className="text-muted-foreground/65 hover:text-foreground"
          >
            {canCreate ? (
              <FilePlus className="size-3.5" aria-hidden />
            ) : item.kind === "external" ? (
              <ExternalLink className="size-3.5" aria-hidden />
            ) : (
              <ArrowUpRight className="size-3.5" aria-hidden />
            )}
          </IconButton>
        </div>
      </div>

      {item.subtitle ? (
        <div className="-mt-1 truncate pl-5 text-[11px] leading-snug text-muted-foreground">
          {item.subtitle}
        </div>
      ) : null}

      {isDocument && projectId && item.documentId ? (
        active ? (
          <div className="flex flex-col gap-1.5 pt-0.5">
            <DocumentPreview
              projectId={projectId}
              documentId={item.documentId}
              version={version}
              frameClassName="pointer-events-none"
            />
          </div>
        ) : (
          <DocumentPreviewSnippet
            projectId={projectId}
            documentId={item.documentId}
            title={item.title}
          />
        )
      ) : null}
    </div>
  );
}

function useRightColumnGeometry(editor: Editor, scrollRef: RefObject<HTMLDivElement | null>) {
  const [geometry, setGeometry] = useState<RightColumnGeometry>({
    containerWidth: 0,
    proseRight: 0,
    gutterRight: 0,
    left: 0,
    width: 0,
  });

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || editor.isDestroyed) return;
    const prose = editor.view.dom;
    let frame = 0;

    const measure = () => {
      const next = measureRightColumn(scroll, prose);
      setGeometry((prev) =>
        prev.containerWidth === next.containerWidth &&
        prev.proseRight === next.proseRight &&
        prev.gutterRight === next.gutterRight &&
        prev.left === next.left &&
        prev.width === next.width
          ? prev
          : next,
      );
    };

    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };

    const observer = new ResizeObserver(schedule);
    observer.observe(scroll);
    observer.observe(prose);
    measure();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [editor, scrollRef]);

  return geometry;
}
