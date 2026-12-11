import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { PickerSection } from "@/components/ui/picker";
import { role } from "@/components/ui/roles";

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
  onLoadMore,
  children,
}: {
  feed: ChatFeedState;
  isEmpty: boolean;
  empty?: ReactNode;
  density?: "menu";
  iconSlot?: boolean;
  mode?: "list" | "picker-section" | "picker-sections";
  label?: string;
  onLoadMore?: () => void;
  children: ReactNode;
}) {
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
    onLoadMore?.();
    void feed.fetchNextPage();
  };
  const showMoreRow = (
    <ListRow
      density={density}
      onOpen={loadMore}
      disabled={busy}
      title={
        <span className={role.secondary}>
          {feed.isFetchingNextPage ? <Trans>Loading more…</Trans> : <Trans>Show more</Trans>}
        </span>
      }
    />
  );
  const moreError = (
    <InlineErrorRow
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
