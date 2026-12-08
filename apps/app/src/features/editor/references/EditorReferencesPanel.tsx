import { t } from "@lingui/core/macro";
import { useQuery } from "@tanstack/react-query";
import type { Editor } from "@tiptap/core";
import {
  ExternalLink,
  FilePlus,
  FileQuestion,
  FileText,
  Folder,
  Globe,
  LocateFixed,
  StickyNote,
} from "lucide-react";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";

import { getProjectDocumentRead } from "@/client/api/projects-api";
import { IconButton } from "@/components/ui/icon-button";
import { followLinkFrom } from "@/core/editor/links";
import { measureRightColumn, type RightColumnGeometry } from "@/features/editor/editor-column";
import { useEditorScope } from "@/features/editor/editor-scope";
import { resolveMissingLinkCreation } from "@/features/editor/surfaces/link/link-location";
import { parseMarkdownPreview } from "@/features/editor/surfaces/link/markdown-preview";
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
  const { createAndOpen } = useCreateAndOpenDocument(projectId, draftId);

  const [filter, setFilter] = useState<ReferencesFilter>("all");
  const locateCycleRef = useRef<Map<string, number>>(new Map());
  const geometry = useRightColumnGeometry(editor, scrollRef);

  // If the active filter's count drops to 0 (for filters that hide at zero), fall back to "all".
  const effectiveFilter: ReferencesFilter =
    filter === "docs" && counts.docs === 0
      ? "all"
      : filter === "external" && counts.external === 0
        ? "all"
        : filter === "missing" && counts.missing === 0
          ? "all"
          : filter;

  const filteredReferences = references.filter((item) => {
    if (effectiveFilter === "all") return true;
    if (effectiveFilter === "notes") return item.kind === "note";
    if (effectiveFilter === "docs") return item.kind === "doc";
    if (effectiveFilter === "external") return item.kind === "external";
    return item.kind === "missing";
  });

  const internalReferences =
    effectiveFilter === "all"
      ? filteredReferences.filter((item) => item.kind !== "external")
      : filteredReferences;
  const externalReferences =
    effectiveFilter === "all" ? filteredReferences.filter((item) => item.kind === "external") : [];

  const handleOpenRow = (item: ChapterReferenceItem) => {
    if (item.resolution?.state === "missing") {
      const creation = resolveMissingLinkCreation(item.href, holderUri);
      if (creation && createAndOpen(creation)) return;
    }
    followLinkFrom(editor, { ref: item.ref, href: item.href });
  };

  const handleLocate = (item: ChapterReferenceItem) => {
    if (editor.isDestroyed) return;
    const liveOccurrences = findReferenceOccurrences(editor, item.key);
    if (liveOccurrences.length === 0) return;
    const prev = locateCycleRef.current.get(item.key) ?? -1;
    const nextIndex = (prev + 1) % liveOccurrences.length;
    locateCycleRef.current.set(item.key, nextIndex);
    const occurrence = liveOccurrences[nextIndex];
    if (!occurrence) return;

    const docSize = editor.state.doc.content.size;
    const from = Math.max(0, Math.min(occurrence.from, docSize));
    const to = Math.max(from, Math.min(occurrence.to, docSize));
    editor.commands.setTextSelection({ from, to });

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

  const filterChips: Array<{ id: ReferencesFilter; label: string; count: number }> = [
    { id: "all", label: t`All`, count: counts.all },
    { id: "notes", label: t`Notes`, count: counts.notes },
  ];
  if (counts.docs > 0) filterChips.push({ id: "docs", label: t`Docs`, count: counts.docs });
  if (counts.external > 0)
    filterChips.push({ id: "external", label: t`External`, count: counts.external });
  if (counts.missing > 0)
    filterChips.push({ id: "missing", label: t`Missing`, count: counts.missing });

  return (
    <div className="pointer-events-none sticky top-0 z-20 h-0 overflow-visible">
      <aside
        aria-label={t`References in this chapter`}
        style={{ left: geometry.left, width: geometry.width, height: "100cqh" }}
        className="pointer-events-auto absolute top-0 flex flex-col pt-4 pb-12"
      >
        {/* Filter chips */}
        <fieldset
          className="flex shrink-0 flex-wrap items-center gap-1 border-0 p-0 pb-2"
          aria-label={t`Filter references`}
        >
          {filterChips.map((chip) => {
            const active = effectiveFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(chip.id)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-focus",
                  active
                    ? "bg-ink-fill-strong text-foreground"
                    : "text-muted-foreground hover:bg-ink-fill hover:text-foreground",
                )}
              >
                <span>{chip.label}</span>
                {chip.count > 0 ? (
                  <span className="text-[11px] tabular-nums opacity-75">{chip.count}</span>
                ) : null}
              </button>
            );
          })}
        </fieldset>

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
            <div className="flex flex-col gap-1.5">
              {internalReferences.map((item) => (
                <ReferencePanelCard
                  key={item.key}
                  projectId={projectId}
                  item={item}
                  onOpen={() => handleOpenRow(item)}
                  onLocate={() => handleLocate(item)}
                />
              ))}

              {externalReferences.length > 0 ? (
                <>
                  {internalReferences.length > 0 ? (
                    <div className="px-2 pt-2.5 pb-0.5 text-[11px] font-medium text-muted-foreground">
                      {t`External`}
                    </div>
                  ) : null}
                  {externalReferences.map((item) => (
                    <ReferencePanelCard
                      key={item.key}
                      projectId={projectId}
                      item={item}
                      onOpen={() => handleOpenRow(item)}
                      onLocate={() => handleLocate(item)}
                    />
                  ))}
                </>
              ) : null}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

function ReferencePanelCard({
  projectId,
  item,
  onOpen,
  onLocate,
}: {
  projectId: string | null;
  item: ChapterReferenceItem;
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

  return (
    <div
      data-links-panel-row={item.kind}
      className={cn(
        "rounded-lg border px-2.5 py-2 transition-colors hover:border-border",
        item.kind === "missing"
          ? "border-dashed border-border-subtle bg-transparent"
          : "border-border-subtle/80 bg-card/70 hover:bg-card",
      )}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onOpen}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left focus-visible:outline-2 focus-visible:outline-focus"
        >
          <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate text-[13px] leading-snug font-medium text-foreground">
            {item.title}
          </span>
          {item.kind === "external" ? (
            <ExternalLink className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          ) : null}
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {item.occurrenceCount > 1 ? (
            <span className="text-[11px] tabular-nums text-muted-foreground">
              ×{item.occurrenceCount}
            </span>
          ) : null}
          {item.kind === "missing" ? (
            <IconButton
              size="xs"
              variant="ghost"
              label={t`Create document`}
              onClick={onOpen}
              className="text-muted-foreground/70 hover:text-foreground"
            >
              <FilePlus className="size-3.5" aria-hidden />
            </IconButton>
          ) : null}
          <IconButton
            size="xs"
            variant="ghost"
            label={
              item.occurrenceCount > 1 ? t`Locate next occurrence in chapter` : t`Locate in chapter`
            }
            onClick={onLocate}
            className="text-muted-foreground/60 hover:text-foreground"
          >
            <LocateFixed className="size-3.5" aria-hidden />
          </IconButton>
        </div>
      </div>

      {item.subtitle ? (
        <div className="mt-0.5 truncate pl-5 text-[11px] leading-snug text-muted-foreground">
          {item.subtitle}
        </div>
      ) : null}

      {isDocument && projectId && item.documentId ? (
        <InlineReferenceSnippet projectId={projectId} documentId={item.documentId} />
      ) : null}
    </div>
  );
}

function InlineReferenceSnippet({
  projectId,
  documentId,
}: {
  projectId: string;
  documentId: string;
}) {
  const query = useQuery({
    queryKey: ["link-preview", "read", projectId, documentId],
    queryFn: ({ signal }) => getProjectDocumentRead(projectId, documentId, { signal }),
    staleTime: 60_000,
    retry: false,
  });

  if (query.isPending || query.isError || !query.data) return null;
  if (!("content" in query.data) || typeof query.data.content !== "string") return null;

  const blocks = parseMarkdownPreview(query.data.content);
  if (blocks.length === 0) return null;

  const snippet = blocks
    .slice(0, 3)
    .map((block) => block.text)
    .join(" ");
  if (!snippet) return null;

  return (
    <p className="mt-1 line-clamp-2 pl-5 text-[11.5px] leading-snug text-muted-foreground">
      {snippet}
    </p>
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
