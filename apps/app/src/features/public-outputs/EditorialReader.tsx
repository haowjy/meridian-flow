import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type {
  OutputCommentAnchor,
  PublicOutput,
  PublicOutputComment,
  PublicOutputItem,
} from "@meridian/contracts/outputs";
import { ArrowLeft, ArrowRight, MessageSquare } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getPublicOutputItem, listPublicOutputComments } from "@/client/api/public-outputs-api";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { ListLine } from "@/components/ui/list-row";
import { role } from "@/components/ui/roles";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { flattenNavDocuments } from "./nav-tree";
import { PublicCommentsPanel } from "./PublicCommentsPanel";
import { PublicMarkdown } from "./PublicMarkdown";
import { SnapshotNavTree } from "./SnapshotNavTree";

const MAX_QUOTE_CHARS = 300;
const CONTEXT_CHARS = 48;
const XL_MEDIA_QUERY = "(min-width: 1280px)";

function subscribeXl(onChange: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mql = window.matchMedia(XL_MEDIA_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function isXlViewport(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.(XL_MEDIA_QUERY).matches);
}

type SelectionPopup = {
  top: number;
  left: number;
  anchor: OutputCommentAnchor;
};

function buildAnchorFromSelection(container: HTMLElement): SelectionPopup | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return null;
  const quote = selection.toString().trim();
  if (!quote) return null;

  const fullText = container.textContent ?? "";
  const idx = fullText.indexOf(quote);
  const prefix = idx > 0 ? fullText.slice(Math.max(0, idx - CONTEXT_CHARS), idx) : undefined;
  const suffix =
    idx >= 0 ? fullText.slice(idx + quote.length, idx + quote.length + CONTEXT_CHARS) : undefined;

  const rect = range.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  return {
    top: Math.max(8, rect.top - containerRect.top - 36),
    left: Math.min(
      Math.max(8, rect.left - containerRect.left),
      Math.max(8, containerRect.width - 110),
    ),
    anchor: {
      quote: quote.slice(0, MAX_QUOTE_CHARS),
      ...(prefix ? { prefix } : {}),
      ...(suffix ? { suffix } : {}),
    },
  };
}

export function EditorialReader({
  slugOrToken,
  publicOutput,
  selectedItemKey,
  onSelectItem,
  isSignedIn,
  mobileNavOpen,
  onMobileNavOpenChange,
  commentsOpen,
  onCommentsOpenChange,
  onOpenCommentsCountChange,
}: {
  slugOrToken: string;
  publicOutput: PublicOutput;
  selectedItemKey: string | null;
  onSelectItem: (itemKey: string) => void;
  isSignedIn: boolean;
  mobileNavOpen: boolean;
  onMobileNavOpenChange: (open: boolean) => void;
  commentsOpen: boolean;
  onCommentsOpenChange: (open: boolean) => void;
  onOpenCommentsCountChange: (count: number) => void;
}) {
  const flatDocs = useMemo(
    () => flattenNavDocuments(publicOutput.snapshot.navTree),
    [publicOutput.snapshot.navTree],
  );
  const activeKey = selectedItemKey ?? flatDocs[0]?.itemKey ?? null;
  const activeIndex = activeKey ? flatDocs.findIndex((doc) => doc.itemKey === activeKey) : -1;
  const prevDoc = activeIndex > 0 ? flatDocs[activeIndex - 1] : null;
  const nextDoc =
    activeIndex >= 0 && activeIndex < flatDocs.length - 1 ? flatDocs[activeIndex + 1] : null;

  const [itemData, setItemData] = useState<PublicOutputItem["item"] | null>(null);
  const [itemLoading, setItemLoading] = useState(false);
  const [itemError, setItemError] = useState(false);
  const [itemReloadSeq, setItemReloadSeq] = useState(0);

  const [comments, setComments] = useState<PublicOutputComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState(false);
  const [commentsReloadSeq, setCommentsReloadSeq] = useState(0);

  const [draftAnchor, setDraftAnchor] = useState<OutputCommentAnchor | null>(null);
  const [selectionPopup, setSelectionPopup] = useState<SelectionPopup | null>(null);
  const isXl = useSyncExternalStore(subscribeXl, isXlViewport, () => true);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const proseRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!activeKey) {
      setItemData(null);
      setItemLoading(false);
      setItemError(false);
      return;
    }
    const controller = new AbortController();
    setItemLoading(true);
    setItemError(false);
    setSelectionPopup(null);
    void getPublicOutputItem(slugOrToken, activeKey, {
      snapshotId: publicOutput.snapshot.id,
      signal: controller.signal,
    })
      .then((res) => {
        setItemData(res.item);
        scrollRef.current?.scrollTo({ top: 0 });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        console.warn("Failed to load public output item", error);
        setItemError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setItemLoading(false);
      });
    return () => controller.abort();
  }, [slugOrToken, activeKey, publicOutput.snapshot.id, itemReloadSeq]);

  useEffect(() => {
    if (!publicOutput.capabilities.comments) {
      setComments([]);
      onOpenCommentsCountChange(0);
      return;
    }
    const controller = new AbortController();
    setCommentsLoading(true);
    setCommentsError(false);
    void listPublicOutputComments(slugOrToken, { signal: controller.signal })
      .then((list) => {
        setComments(list);
        onOpenCommentsCountChange(list.filter((c) => c.status === "open").length);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        console.warn("Failed to load public comments", error);
        setCommentsError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setCommentsLoading(false);
      });
    return () => controller.abort();
  }, [
    slugOrToken,
    publicOutput.capabilities.comments,
    commentsReloadSeq,
    onOpenCommentsCountChange,
  ]);

  const handleSelectionUpdate = useCallback(() => {
    if (!publicOutput.capabilities.comments || !proseRef.current) {
      setSelectionPopup(null);
      return;
    }
    setSelectionPopup(buildAnchorFromSelection(proseRef.current));
  }, [publicOutput.capabilities.comments]);

  useEffect(() => {
    if (!publicOutput.capabilities.comments) return;
    const handleSelectionChange = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) {
        setSelectionPopup(null);
      }
    };
    document.addEventListener("pointerup", handleSelectionUpdate);
    document.addEventListener("keyup", handleSelectionUpdate);
    document.addEventListener("selectionchange", handleSelectionChange);
    return () => {
      document.removeEventListener("pointerup", handleSelectionUpdate);
      document.removeEventListener("keyup", handleSelectionUpdate);
      document.removeEventListener("selectionchange", handleSelectionChange);
    };
  }, [publicOutput.capabilities.comments, handleSelectionUpdate]);

  const handleCommentCreated = useCallback(
    (created: PublicOutputComment) => {
      setComments((prev) => {
        const next = [...prev, created];
        onOpenCommentsCountChange(next.filter((c) => c.status === "open").length);
        return next;
      });
    },
    [onOpenCommentsCountChange],
  );

  const handleSelectDoc = useCallback(
    (itemKey: string) => {
      onSelectItem(itemKey);
      onMobileNavOpenChange(false);
    },
    [onSelectItem, onMobileNavOpenChange],
  );

  const navContent = (
    <div className="flex h-full flex-col overflow-y-auto">
      <div className="px-3.5 pt-3 pb-1">
        <span className={role.groupLabel}>
          <Trans>Chapters</Trans>
        </span>
      </div>
      <SnapshotNavTree
        nodes={publicOutput.snapshot.navTree}
        selectedItemKey={activeKey}
        onSelectDocument={handleSelectDoc}
      />
    </div>
  );

  const commentsPanel = publicOutput.capabilities.comments ? (
    <PublicCommentsPanel
      slugOrToken={slugOrToken}
      currentItemKey={activeKey}
      comments={comments}
      isLoading={commentsLoading}
      isError={commentsError}
      onRetry={() => setCommentsReloadSeq((n) => n + 1)}
      isSignedIn={isSignedIn}
      requireAuthorName={!isSignedIn && publicOutput.output.access === "public"}
      draftAnchor={draftAnchor}
      onClearAnchor={() => setDraftAnchor(null)}
      onCommentCreated={handleCommentCreated}
      onClose={() => onCommentsOpenChange(false)}
    />
  ) : null;

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside className="hidden w-60 shrink-0 border-r border-border-subtle bg-chrome lg:block">
        {navContent}
      </aside>

      <Sheet open={mobileNavOpen} onOpenChange={onMobileNavOpenChange}>
        <SheetContent side="left" className="w-72 gap-0 bg-chrome p-0">
          <SheetHeader className="border-b border-border-subtle px-4 py-3">
            <SheetTitle>{publicOutput.output.title}</SheetTitle>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto">{navContent}</div>
        </SheetContent>
      </Sheet>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto bg-paper">
        <article className="mx-auto max-w-[68ch] px-5 py-10 sm:px-8">
          {!activeKey ? (
            <ListLine>
              <Trans>This release has no readable documents.</Trans>
            </ListLine>
          ) : itemError ? (
            <InlineErrorRow
              message={t`Couldn't load this chapter.`}
              onRetry={() => setItemReloadSeq((n) => n + 1)}
            />
          ) : itemLoading && !itemData ? (
            <ListLine status>
              <Trans>Loading…</Trans>
            </ListLine>
          ) : itemData ? (
            <>
              <header className="mb-8 border-b border-border-subtle pb-4">
                <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                  {itemData.title}
                </h1>
              </header>
              <div ref={proseRef} className="relative">
                {selectionPopup ? (
                  <div
                    className="absolute z-20"
                    style={{ top: selectionPopup.top, left: selectionPopup.left }}
                  >
                    <Button
                      type="button"
                      size="xs"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setDraftAnchor(selectionPopup.anchor);
                        setSelectionPopup(null);
                        onCommentsOpenChange(true);
                      }}
                    >
                      <MessageSquare className="size-3" aria-hidden />
                      <Trans>Comment</Trans>
                    </Button>
                  </div>
                ) : null}
                <PublicMarkdown
                  markdown={itemData.markdown}
                  slugOrToken={slugOrToken}
                  currentItemKey={itemData.itemKey}
                  onNavigateItem={handleSelectDoc}
                />
              </div>

              {prevDoc || nextDoc ? (
                <nav
                  aria-label={t`Chapter navigation`}
                  className="mt-12 flex items-center justify-between gap-4 border-t border-border-subtle pt-6"
                >
                  {prevDoc ? (
                    <Button
                      type="button"
                      variant="quiet"
                      size="sm"
                      onClick={() => handleSelectDoc(prevDoc.itemKey)}
                    >
                      <ArrowLeft className="size-3.5" aria-hidden />
                      <span className="max-w-44 truncate">{prevDoc.title}</span>
                    </Button>
                  ) : (
                    <span />
                  )}
                  {nextDoc ? (
                    <Button
                      type="button"
                      variant="quiet"
                      size="sm"
                      onClick={() => handleSelectDoc(nextDoc.itemKey)}
                    >
                      <span className="max-w-44 truncate">{nextDoc.title}</span>
                      <ArrowRight className="size-3.5" aria-hidden />
                    </Button>
                  ) : (
                    <span />
                  )}
                </nav>
              ) : null}
            </>
          ) : null}
        </article>
      </div>

      {publicOutput.capabilities.comments && commentsOpen ? (
        isXl ? (
          <aside className="w-80 shrink-0 border-l border-border-subtle bg-chrome">
            {commentsPanel}
          </aside>
        ) : (
          <Sheet open={commentsOpen} onOpenChange={onCommentsOpenChange}>
            <SheetContent side="right" showCloseButton={false} className="w-80 gap-0 p-0">
              {commentsPanel}
            </SheetContent>
          </Sheet>
        )
      ) : null}
    </div>
  );
}
