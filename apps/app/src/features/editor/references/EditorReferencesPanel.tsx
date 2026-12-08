import { t } from "@lingui/core/macro";
import { formatAddress, parseToolAddress, resolveHref } from "@meridian/contracts/address";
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
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { IconButton } from "@/components/ui/icon-button";
import { followLinkFrom } from "@/core/editor/links";
import { draftTreeVersion, LIVE_VERSION } from "@/core/project-tree/tree-version";
import { commentColumnMetrics } from "@/features/editor/editor-column";
import { useEditorScope } from "@/features/editor/editor-scope";
import { LinkPreviewCard } from "@/features/editor/surfaces/link/LinkPreviewCard";
import { useEditorLinkDestination } from "@/features/editor/surfaces/link/ProjectLinkRuntime";
import {
  linkCreationTarget,
  useCreateLinkedDocument,
} from "@/features/links/use-create-linked-document";
import { useOpenCreatedDocument } from "@/features/project/review-launch";
import { cn } from "@/lib/utils";

import type { ChapterReferenceItem, ChapterReferencesCounts } from "./useChapterReferences";

type ReferencesFilter = "all" | "notes" | "docs" | "external" | "missing";

const HOVER_CLOSE_DELAY_MS = 150;
const CARD_GAP_PX = 8;
const VIEWPORT_MARGIN_PX = 8;

type HoveredRow = {
  item: ChapterReferenceItem;
  anchorRect: DOMRect;
};

export function EditorReferencesPanel({
  editor,
  scrollRef,
  references: links,
  counts,
}: {
  editor: Editor;
  scrollRef: RefObject<HTMLDivElement | null>;
  references: readonly ChapterReferenceItem[];
  counts: ChapterReferencesCounts;
}) {
  const { projectId, draftId, holderUri } = useEditorScope();
  const open = useEditorLinkDestination();
  const openCreated = useOpenCreatedDocument(draftId);
  const version = draftId ? draftTreeVersion(draftId) : LIVE_VERSION;
  const { create } = useCreateLinkedDocument(projectId, version);

  const [filter, setFilter] = useState<ReferencesFilter>("all");
  const locateCycleRef = useRef<Map<string, number>>(new Map());
  const geometry = useRightColumnGeometry(editor, scrollRef);

  // Hover preview state with 150ms interactive bridge.
  const [hovered, setHovered] = useState<HoveredRow | null>(null);
  const pointerInCardRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);
  const [cardElement, setCardElement] = useState<HTMLDivElement | null>(null);

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      if (!pointerInCardRef.current) setHovered(null);
    }, HOVER_CLOSE_DELAY_MS);
  }, [cancelClose]);

  useEffect(() => cancelClose, [cancelClose]);

  // If the active filter's count drops to 0 (for filters that hide at zero), fall back to "all".
  const effectiveFilter: ReferencesFilter =
    filter === "docs" && counts.docs === 0
      ? "all"
      : filter === "external" && counts.external === 0
        ? "all"
        : filter === "missing" && counts.missing === 0
          ? "all"
          : filter;

  const filteredLinks = links.filter((item) => {
    if (effectiveFilter === "all") return true;
    if (effectiveFilter === "notes") return item.kind === "note";
    if (effectiveFilter === "docs") return item.kind === "doc";
    if (effectiveFilter === "external") return item.kind === "external";
    return item.kind === "missing";
  });

  const internalLinks =
    effectiveFilter === "all"
      ? filteredLinks.filter((item) => item.kind !== "external")
      : filteredLinks;
  const externalLinks =
    effectiveFilter === "all" ? filteredLinks.filter((item) => item.kind === "external") : [];

  const handleOpenRow = (item: ChapterReferenceItem) => {
    setHovered(null);
    if (item.resolution?.state === "missing") {
      const baseAddress = holderUri ? parseToolAddress(holderUri) : null;
      const resolved = resolveHref(item.href, baseAddress);
      const creation = linkCreationTarget(resolved ? formatAddress(resolved) : null);
      if (creation) {
        const made = create(creation);
        if (made) {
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
          return;
        }
      }
    }
    followLinkFrom(editor, { ref: item.ref, href: item.href });
  };

  const handleLocate = (item: ChapterReferenceItem) => {
    if (editor.isDestroyed || item.occurrences.length === 0) return;
    const prev = locateCycleRef.current.get(item.key) ?? -1;
    const nextIndex = (prev + 1) % item.occurrences.length;
    locateCycleRef.current.set(item.key, nextIndex);
    const occurrence = item.occurrences[nextIndex];
    if (!occurrence) return;

    const docSize = editor.state.doc.content.size;
    const from = Math.max(0, Math.min(occurrence.from, docSize));
    const to = Math.max(from, Math.min(occurrence.to, docSize));
    editor.commands.setTextSelection({ from, to });

    try {
      const domAt = editor.view.domAtPos(Math.min(from + 1, docSize));
      const el = domAt.node instanceof Element ? domAt.node : domAt.node.parentElement;
      const anchor = el?.closest("a") ?? el;
      anchor?.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    } catch {
      // Fall back to ProseMirror scrollIntoView if DOM mapping fails.
      editor.commands.scrollIntoView();
    }
  };

  const cardPosition = useBesideRowPosition(cardElement, hovered?.anchorRect ?? null);

  if (geometry.proseRight <= 0) return null;

  const {
    gap,
    width: panelWidth,
    rightPad,
  } = commentColumnMetrics(geometry.containerWidth, geometry.gutterRight);
  const panelLeft =
    geometry.containerWidth > 0
      ? Math.min(
          geometry.gutterRight + gap,
          Math.max(0, geometry.containerWidth - panelWidth - rightPad),
        )
      : geometry.gutterRight + gap;

  const filterChips: Array<{ id: ReferencesFilter; label: string; count: number }> = [
    { id: "all", label: t`All`, count: counts.all },
    { id: "notes", label: t`Notes`, count: counts.notes },
  ];
  if (counts.docs > 0) filterChips.push({ id: "docs", label: t`Docs`, count: counts.docs });
  if (counts.external > 0)
    filterChips.push({ id: "external", label: t`External`, count: counts.external });
  if (counts.missing > 0)
    filterChips.push({ id: "missing", label: t`Missing`, count: counts.missing });

  // Resolve latest item data for hovered preview so mutations/resolutions reflect live.
  const hoveredLiveItem = hovered
    ? (links.find((candidate) => candidate.key === hovered.item.key) ?? hovered.item)
    : null;

  return (
    <div className="pointer-events-none sticky top-0 z-20 h-0 overflow-visible">
      <aside
        aria-label={t`Links in this chapter`}
        style={{ left: panelLeft, width: panelWidth, height: "100cqh" }}
        className="pointer-events-auto absolute top-0 flex flex-col pt-4 pb-12"
      >
        {/* Filter chips */}
        <div
          className="flex shrink-0 flex-wrap items-center gap-1 pb-2"
          role="tablist"
          aria-label={t`Filter links`}
        >
          {filterChips.map((chip) => {
            const active = effectiveFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                role="tab"
                aria-selected={active}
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
        </div>

        {/* Full-height scrollable links list (borderless on paper surface) */}
        <div className="app-scroll min-h-0 flex-1 overflow-y-auto pr-0.5">
          {links.length === 0 ? (
            <div className="px-1.5 py-6 text-xs text-muted-foreground">
              <p className="font-medium text-foreground/80">{t`No links in this chapter`}</p>
              <p className="mt-1 leading-relaxed">
                {t`Link a note, document, or URL from the toolbar or by typing @.`}
              </p>
            </div>
          ) : filteredLinks.length === 0 ? (
            <div className="px-1.5 py-6 text-xs text-muted-foreground">
              {effectiveFilter === "notes"
                ? t`No linked notes in this chapter.`
                : t`No matching links.`}
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {internalLinks.map((item) => (
                <LinkPanelRow
                  key={item.key}
                  item={item}
                  onOpen={() => handleOpenRow(item)}
                  onLocate={() => handleLocate(item)}
                  onHoverStart={(rect) => {
                    cancelClose();
                    setHovered({ item, anchorRect: rect });
                  }}
                  onHoverEnd={scheduleClose}
                />
              ))}
              {externalLinks.length > 0 ? (
                <>
                  {internalLinks.length > 0 ? (
                    <div className="px-1.5 pt-2.5 pb-1 text-[11px] font-medium text-muted-foreground">
                      {t`External`}
                    </div>
                  ) : null}
                  {externalLinks.map((item) => (
                    <LinkPanelRow
                      key={item.key}
                      item={item}
                      onOpen={() => handleOpenRow(item)}
                      onLocate={() => handleLocate(item)}
                      onHoverStart={(rect) => {
                        cancelClose();
                        setHovered({ item, anchorRect: rect });
                      }}
                      onHoverEnd={scheduleClose}
                    />
                  ))}
                </>
              ) : null}
            </div>
          )}
        </div>
      </aside>

      {/* Shared Google Docs-style Link Preview Card beside hovered row */}
      {hovered && hoveredLiveItem && typeof document !== "undefined"
        ? createPortal(
            <LinkPreviewCard
              cardRef={setCardElement}
              editor={editor}
              target={hoveredLiveItem.target}
              refValue={hoveredLiveItem.ref}
              resolution={hoveredLiveItem.resolution}
              range={hoveredLiveItem.occurrences[0] ?? null}
              visible
              style={{
                position: "fixed",
                left:
                  cardPosition?.left ?? Math.max(VIEWPORT_MARGIN_PX, hovered.anchorRect.left - 312),
                top: cardPosition?.top ?? hovered.anchorRect.top,
              }}
              onPointerEnter={() => {
                pointerInCardRef.current = true;
                cancelClose();
              }}
              onPointerLeave={() => {
                pointerInCardRef.current = false;
                scheduleClose();
              }}
              onClose={() => {
                pointerInCardRef.current = false;
                setHovered(null);
              }}
            />,
            document.body,
          )
        : null}
    </div>
  );
}

function LinkPanelRow({
  item,
  onOpen,
  onLocate,
  onHoverStart,
  onHoverEnd,
}: {
  item: ChapterReferenceItem;
  onOpen: () => void;
  onLocate: () => void;
  onHoverStart: (rect: DOMRect) => void;
  onHoverEnd: () => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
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

  return (
    <div
      ref={rowRef}
      data-links-panel-row={item.kind}
      onPointerEnter={() => {
        const rect = rowRef.current?.getBoundingClientRect();
        if (rect) onHoverStart(rect);
      }}
      onPointerLeave={onHoverEnd}
      className={cn(
        "group flex items-start gap-1 rounded-md px-1.5 py-1.5 transition-colors hover:bg-ink-fill/75",
        item.kind === "missing" && "border border-dashed border-border-subtle/80",
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-start gap-2 text-left focus-visible:outline-2 focus-visible:outline-focus"
      >
        <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1">
            <span className="truncate text-xs font-medium text-foreground">{item.title}</span>
            {item.kind === "external" ? (
              <ExternalLink className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            ) : null}
          </span>
          {item.subtitle ? (
            <span className="truncate text-[11px] text-muted-foreground">{item.subtitle}</span>
          ) : null}
        </span>
      </button>

      <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
        {item.occurrences.length > 1 ? (
          <span
            className="rounded px-1 text-[10.5px] font-medium tabular-nums text-muted-foreground"
            title={t`${item.occurrences.length} occurrences`}
          >
            ×{item.occurrences.length}
          </span>
        ) : null}
        {item.kind === "missing" ? (
          <IconButton
            size="xs"
            variant="ghost"
            label={t`Create`}
            onClick={onOpen}
            className="opacity-70 group-hover:opacity-100"
          >
            <FilePlus className="size-3.5" aria-hidden />
          </IconButton>
        ) : null}
        <IconButton
          size="xs"
          variant="ghost"
          label={t`Locate in chapter`}
          onClick={onLocate}
          className="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
        >
          <LocateFixed className="size-3.5" aria-hidden />
        </IconButton>
      </div>
    </div>
  );
}

function useRightColumnGeometry(editor: Editor, scrollRef: RefObject<HTMLDivElement | null>) {
  const [geometry, setGeometry] = useState({
    containerWidth: 0,
    proseRight: 0,
    gutterRight: 0,
  });

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || editor.isDestroyed) return;
    const prose = editor.view.dom;
    let frame = 0;

    const measure = () => {
      if (!scroll || editor.isDestroyed) return;
      const { left } = scroll.getBoundingClientRect();
      const x = scroll.scrollLeft - left - scroll.clientLeft;
      const padRight = Number.parseFloat(getComputedStyle(prose).paddingRight) || 0;
      const proseRight = prose.getBoundingClientRect().right + x - padRight;
      let gutterRight = proseRight;
      for (const control of prose.querySelectorAll(".meridian-review-pair")) {
        gutterRight = Math.max(gutterRight, control.getBoundingClientRect().right + x);
      }
      const containerWidth = scroll.clientWidth;
      setGeometry((prev) =>
        prev.containerWidth === containerWidth &&
        prev.proseRight === proseRight &&
        prev.gutterRight === gutterRight
          ? prev
          : { containerWidth, proseRight, gutterRight },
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

function useBesideRowPosition(
  card: HTMLElement | null,
  anchorRect: DOMRect | null,
): { left: number; top: number } | null {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!card || !anchorRect) {
      setPosition(null);
      return;
    }
    const compute = () => {
      const box = card.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const preferredLeft = anchorRect.left - box.width - CARD_GAP_PX;
      const left =
        preferredLeft >= VIEWPORT_MARGIN_PX
          ? preferredLeft
          : Math.min(
              vw - box.width - VIEWPORT_MARGIN_PX,
              Math.max(VIEWPORT_MARGIN_PX, anchorRect.right + CARD_GAP_PX),
            );
      const top = Math.max(
        VIEWPORT_MARGIN_PX,
        Math.min(anchorRect.top, vh - box.height - VIEWPORT_MARGIN_PX),
      );
      setPosition((prev) =>
        prev && prev.left === left && prev.top === top ? prev : { left, top },
      );
    };
    compute();
    const observer = new ResizeObserver(compute);
    observer.observe(card);
    return () => observer.disconnect();
  }, [card, anchorRect]);

  return position;
}
