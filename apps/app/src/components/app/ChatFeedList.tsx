import { Trans } from "@lingui/react/macro";
import { type ReactNode, useEffect, useRef } from "react";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { PickerSection } from "@/components/ui/picker";
import { role } from "@/components/ui/roles";
import { focusIsFree, lastInputWasKeyboard, moveFocus } from "@/lib/focus-follow";

export type ChatFeedState = {
  data: unknown;
  isPending: boolean;
  isError: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  isPlaceholderData: boolean;
  hasNextPage: boolean;
  refetch: () => unknown;
  fetchNextPage: () => unknown;
};

function listItems(container: HTMLElement, exclude: HTMLElement | null): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>("[data-list-item]")].filter(
    (item) => item !== exclude && !item.matches(":disabled"),
  );
}

export function ChatFeedList({
  feed,
  isEmpty,
  empty,
  density,
  iconSlot = false,
  mode = "list",
  label,
  children,
}: {
  feed: ChatFeedState;
  isEmpty: boolean;
  empty?: ReactNode;
  density?: "menu";
  iconSlot?: boolean;
  mode?: "list" | "picker-section" | "picker-sections";
  label?: string;
  children: ReactNode;
}) {
  const showMoreRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<{ container: HTMLElement; count: number; started: boolean } | null>(
    null,
  );

  // When Show more finishes, move focus onto the first newly loaded row (or Retry on error)
  // before the unmounted button drops focus to body and breaks Escape / keyboard navigation.
  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    if (feed.isFetchingNextPage) {
      pending.started = true;
      return;
    }
    const items = listItems(pending.container, showMoreRef.current);
    if (!pending.started && !feed.isFetchNextPageError && items.length <= pending.count) return;
    pendingFocus.current = null;
    if (document.activeElement !== showMoreRef.current && !focusIsFree()) return;
    const target = feed.isFetchNextPageError
      ? retryRef.current
      : (items[pending.count] ?? items[items.length - 1] ?? showMoreRef.current);
    if (target) moveFocus(target, { ring: lastInputWasKeyboard() });
  }, [feed.isFetchingNextPage, feed.isFetchNextPageError, feed.hasNextPage, feed.data]);

  const state =
    feed.isPending && !feed.data ? (
      <ListLine density={density} iconSlot={iconSlot} status>
        <Trans>Loading…</Trans>
      </ListLine>
    ) : feed.isError && !feed.data ? (
      <InlineErrorRow
        message={<Trans>Couldn't load chats.</Trans>}
        onRetry={() => void feed.refetch()}
      />
    ) : isEmpty && !feed.hasNextPage ? (
      empty ? (
        <ListLine density={density} iconSlot={iconSlot}>
          {empty}
        </ListLine>
      ) : null
    ) : undefined;

  if (state !== undefined) {
    return state && mode === "picker-section" ? (
      <PickerSection label={label} state={state} />
    ) : (
      state
    );
  }

  const busy = feed.isFetchingNextPage || feed.isPlaceholderData;
  const loadMore = () => {
    if (busy) return;
    const button = showMoreRef.current;
    const container =
      mode === "picker-section"
        ? button?.closest("ul")
        : mode === "picker-sections"
          ? button?.closest("ul")?.parentElement
          : button?.closest("[data-list-row]")?.parentElement;
    if (container) {
      pendingFocus.current = {
        container,
        count: listItems(container, button).length,
        started: false,
      };
    }
    void feed.fetchNextPage();
  };
  const showMoreRow = (
    <ListRow
      ref={showMoreRef}
      density={density}
      onOpen={loadMore}
      dimmed={busy}
      controlProps={{ "aria-disabled": busy || undefined }}
      title={
        <span className={role.secondary}>
          {feed.isFetchingNextPage ? <Trans>Loading more…</Trans> : <Trans>Show more</Trans>}
        </span>
      }
    />
  );
  const moreError = (
    <InlineErrorRow
      retryRef={retryRef}
      message={<Trans>More chats couldn't load.</Trans>}
      onRetry={() => void feed.fetchNextPage()}
    />
  );

  if (mode === "picker-section") {
    return (
      <PickerSection label={label}>
        {children}
        {feed.isFetchNextPageError ? (
          <li>{moreError}</li>
        ) : feed.hasNextPage ? (
          <li>{showMoreRow}</li>
        ) : null}
      </PickerSection>
    );
  }

  return (
    <>
      {children}
      {feed.isFetchNextPageError ? (
        moreError
      ) : feed.hasNextPage ? (
        mode === "picker-sections" ? (
          <PickerSection>
            <li>{showMoreRow}</li>
          </PickerSection>
        ) : (
          showMoreRow
        )
      ) : null}
    </>
  );
}
