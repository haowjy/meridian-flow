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
  const root = useRef<HTMLDivElement>(null);
  const showMoreRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<{ before: Set<HTMLElement>; started: boolean } | null>(null);
  const rows = () =>
    [...(root.current?.querySelectorAll<HTMLElement>("[data-list-item]") ?? [])].filter(
      (item) => item !== showMoreRef.current && !item.matches(":disabled"),
    );

  // Show more and Retry unmount when the page lands, which drops focus to body and breaks
  // Escape and arrow keys in a picker: move it to the first row the page added.
  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    if (feed.isFetchingNextPage) {
      pending.started = true;
      return;
    }
    const loaded = rows();
    const added = loaded.find((item) => !pending.before.has(item));
    if (!pending.started && !added) return;
    pendingFocus.current = null;
    const active = document.activeElement;
    if (active !== showMoreRef.current && active !== retryRef.current && !focusIsFree()) return;
    const target = feed.isFetchNextPageError
      ? retryRef.current
      : (added ?? showMoreRef.current ?? loaded.at(-1));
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
    pendingFocus.current = { before: new Set(rows()), started: false };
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
      onRetry={loadMore}
    />
  );

  if (mode === "picker-section") {
    return (
      <div ref={root} className="contents">
        <PickerSection label={label}>
          {children}
          {feed.isFetchNextPageError ? (
            <li>{moreError}</li>
          ) : feed.hasNextPage ? (
            <li>{showMoreRow}</li>
          ) : null}
        </PickerSection>
      </div>
    );
  }

  return (
    <div ref={root} className="contents">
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
    </div>
  );
}
