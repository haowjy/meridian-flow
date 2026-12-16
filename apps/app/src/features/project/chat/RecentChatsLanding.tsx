import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ProjectChatItem } from "@meridian/contracts/protocol";
import { MessageSquare, MessageSquarePlus, Pencil, Pin, PinOff, Trash2, Users } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import { announce, announceError } from "@/client/announcements";
import { usePinChat, useRenameChat } from "@/client/query/chat-commands";
import { effectiveChatState, usePendingSendThreadIds } from "@/client/query/chat-state";
import { useProjectChatFeed } from "@/client/query/useProjectChatFeed";
import { useSpaceMembers, useSpaceRole } from "@/client/query/useSpaceSharing";
import { useCheckThreadCreated, useIsThreadCreated } from "@/client/stores";
import { AskOnce } from "@/components/app/AskOnce";
import { ChatStateMark, needsYouLabel } from "@/components/app/ChatStateMark";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { RowWord } from "@/components/app/RowWord";
import { WorkName } from "@/components/app/WorkName";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  useMenuActionDispatch,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { OverflowMenu } from "@/components/ui/overflow-menu";
import { Picker } from "@/components/ui/picker";
import { role } from "@/components/ui/roles";
import { SettledSearchField } from "@/components/ui/search-field";
import { Skeleton } from "@/components/ui/skeleton";
import { focusMain } from "@/features/editor/focus-on-open";
import { MainSurface } from "@/features/editor/MainSurface";
import { useClock } from "@/hooks/use-clock";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import { formatElapsed } from "@/lib/relative-time";
import { displayThreadTitle } from "@/lib/thread-title";
import { cn } from "@/lib/utils";
import { RecencyGroupedList } from "../RecencyGroupedList";
import { useChatNavigation } from "../routing/chat-navigation";
import { projectAddressHref } from "../routing/project-address";
import { useChatDeleteState } from "../shell/sidebar/ChatDeleteProvider";
import { TitleEditSlot } from "../shell/TitleEditSlot";

export function RecentChatsLanding({ projectId }: { projectId: string }) {
  return (
    <MainSurface joined className="flex min-h-0 flex-1 flex-col">
      <ChatsLanding projectId={projectId} />
    </MainSurface>
  );
}

function ChatsLanding({ projectId }: { projectId: string }) {
  const chat = useChatNavigation();
  const [search, setSearch] = useState<string | null>(null);
  const feed = useProjectChatFeed(projectId, { search, pinnedFirst: !search });
  const now = useClock(60_000);
  const { canEditSpace, isOwner } = useSpaceRole(projectId);
  const { memberCount } = useSpaceMembers(projectId);
  const multiMember = memberCount > 1;
  const accountId = useAccountId();
  const touch = useCoarsePointer();
  const pendingSends = usePendingSendThreadIds();
  const { deletes, notice, refused } = useChatDeleteState();

  const startChat = () => {
    deletes.dismiss();
    void chat.openNewChat();
  };

  if (!search && !feed.isPending && !feed.isError && feed.items.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 text-center">
        <MessageSquare aria-hidden className="mb-3 size-6 text-muted-foreground/60" />
        <p className="text-sm font-medium text-foreground">
          <Trans>No chats yet</Trans>
        </p>
        {canEditSpace ? (
          <Button size="sm" className="mt-4" onClick={startChat}>
            <MessageSquarePlus aria-hidden />
            <Trans>New chat</Trans>
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-col px-4 pt-6 pb-16 sm:px-8 sm:pt-9">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h1 className={role.pageHeading}>
            <Trans>Chats</Trans>
          </h1>
          {canEditSpace ? (
            <Button size="sm" onClick={startChat}>
              <MessageSquarePlus aria-hidden />
              <Trans>New chat</Trans>
            </Button>
          ) : null}
        </div>
        <Picker busy={feed.isFetching} label={t`Chats`}>
          <div className="mb-4">
            <SettledSearchField
              label={t`Find a chat`}
              value={search}
              onSettle={setSearch}
              listItem
              className="w-full"
            />
          </div>
          {notice ? (
            <div className="mb-3 rounded-lg bg-ink-fill px-3 py-2">
              <RowWord
                sentence={t`Deleted “${notice.title}”`}
                word={<Trans>Undo</Trans>}
                label={t`Undo deleting ${notice.title}`}
                onAction={() => void deletes.undo()}
              />
            </div>
          ) : null}
          <RecentChats
            projectId={projectId}
            feed={feed}
            search={search}
            onClearSearch={() => setSearch(null)}
            now={now}
            accountId={accountId}
            canEditSpace={canEditSpace}
            isOwner={isOwner}
            multiMember={multiMember}
            touch={touch}
            pendingSends={pendingSends}
            deletes={deletes}
            refused={refused}
            onOpen={(chatId) => {
              deletes.dismiss();
              focusMain();
              void chat.openChat(chatId);
            }}
          />
        </Picker>
      </div>
    </div>
  );
}

function ChatFeedSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label}>
      <h2 className={cn("mb-1.5", role.subgroupLabel)}>{label}</h2>
      <ul className="flex flex-col gap-0.5">{children}</ul>
    </section>
  );
}

function RecentChats({
  projectId,
  feed,
  search,
  onClearSearch,
  now,
  accountId,
  canEditSpace,
  isOwner,
  multiMember,
  touch,
  pendingSends,
  deletes,
  refused,
  onOpen,
}: {
  projectId: string;
  feed: ReturnType<typeof useProjectChatFeed>;
  search: string | null;
  onClearSearch: () => void;
  now: number;
  accountId: string;
  canEditSpace: boolean;
  isOwner: boolean;
  multiMember: boolean;
  touch: boolean;
  pendingSends: ReadonlySet<string>;
  deletes: ReturnType<typeof useChatDeleteState>["deletes"];
  refused: ReturnType<typeof useChatDeleteState>["refused"];
  onOpen: (chatId: string) => void;
}) {
  const { pinned, unpinned } = useMemo(() => {
    if (search) return { pinned: [] as ProjectChatItem[], unpinned: feed.items };
    const pinnedItems: ProjectChatItem[] = [];
    const rest: ProjectChatItem[] = [];
    for (const item of feed.items) {
      if (item.isFavorite) pinnedItems.push(item);
      else rest.push(item);
    }
    return { pinned: pinnedItems, unpinned: rest };
  }, [feed.items, search]);

  if (feed.isPending) {
    return (
      <div className="flex flex-col gap-2 px-1" role="status" aria-busy="true">
        <span className="sr-only">
          <Trans>Loading recent chats</Trans>
        </span>
        {[0, 1, 2, 3].map((row) => (
          <Skeleton key={row} className="h-14 w-full rounded-lg motion-reduce:animate-none" />
        ))}
      </div>
    );
  }
  if (feed.isError && feed.items.length === 0) {
    return (
      <InlineErrorRow
        message={<Trans>Couldn't load chats.</Trans>}
        onRetry={() => void feed.refetch()}
      />
    );
  }
  if (search && feed.items.length === 0 && !feed.hasNextPage) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center">
        <p className="text-sm text-muted-foreground">
          <Trans>No chats match “{search}”.</Trans>
        </p>
        <Button variant="quiet" size="xs" className="mt-3" onClick={onClearSearch}>
          <Trans>Clear search</Trans>
        </Button>
      </div>
    );
  }

  const renderRow = (item: ProjectChatItem) => (
    <RecentChatRow
      item={item}
      projectId={projectId}
      now={now}
      accountId={accountId}
      canEditSpace={canEditSpace}
      isOwner={isOwner}
      multiMember={multiMember}
      touch={touch}
      chatState={effectiveChatState(item.chatState, pendingSends.has(item.id))}
      deletes={deletes}
      refused={refused}
      onOpen={onOpen}
    />
  );

  return (
    <div
      className={cn(
        "flex flex-col gap-5 transition-opacity",
        feed.isPlaceholderData && "opacity-60",
      )}
    >
      {search ? (
        <ChatFeedSection label={t`Results`}>
          {unpinned.map((item) => (
            <li key={item.id}>{renderRow(item)}</li>
          ))}
        </ChatFeedSection>
      ) : (
        <>
          {pinned.length > 0 ? (
            <ChatFeedSection label={t`Pinned`}>
              {pinned.map((item) => (
                <li key={item.id}>{renderRow(item)}</li>
              ))}
            </ChatFeedSection>
          ) : null}
          {unpinned.length > 0 ? (
            <RecencyGroupedList
              items={unpinned}
              now={now}
              timestamp={(item) => item.lastActivityAt}
              itemKey={(item) => item.id}
              renderItem={renderRow}
              renderGroup={({ key, label, children }) => (
                <ChatFeedSection key={key} label={label}>
                  {children}
                </ChatFeedSection>
              )}
            />
          ) : null}
        </>
      )}

      {feed.isError || feed.isFetchNextPageError ? (
        <p className="px-3 text-xs text-muted-foreground">
          <Trans>Couldn't load more chats.</Trans>{" "}
          <button
            type="button"
            onClick={() => void (feed.isFetchNextPageError ? feed.fetchNextPage() : feed.refetch())}
            className="text-button text-xs"
          >
            <Trans>Retry</Trans>
          </button>
        </p>
      ) : feed.hasNextPage ? (
        <div className="px-3 pt-1">
          <Button
            variant="quiet"
            size="sm"
            onClick={() => void feed.fetchNextPage()}
            disabled={feed.isFetchingNextPage || feed.isPlaceholderData}
            className={role.secondary}
          >
            {feed.isFetchingNextPage ? <Trans>Loading more…</Trans> : <Trans>Show more</Trans>}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function RecentChatRow({
  item,
  projectId,
  now,
  accountId,
  canEditSpace,
  isOwner,
  multiMember,
  touch,
  chatState,
  deletes,
  refused,
  onOpen,
}: {
  item: ProjectChatItem;
  projectId: string;
  now: number;
  accountId: string;
  canEditSpace: boolean;
  isOwner: boolean;
  multiMember: boolean;
  touch: boolean;
  chatState: ReturnType<typeof effectiveChatState>;
  deletes: ReturnType<typeof useChatDeleteState>["deletes"];
  refused: ReturnType<typeof useChatDeleteState>["refused"];
  onOpen: (chatId: string) => void;
}) {
  const created = useIsThreadCreated(item.id);
  const isCreated = useCheckThreadCreated();
  const title = displayThreadTitle(item.title);
  const canMutateChat = canEditSpace && (!item.userId || item.userId === accountId || isOwner);
  const showSharedMark = multiMember && item.visibility === "space";
  const replying = chatState.state === "working";
  const [menuOpen, setMenuOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const { dispatch, onCloseAutoFocus } = useMenuActionDispatch();

  const rename = useRenameChat(projectId, item.id, (confirmed) => {
    announce(t`Renamed to ${confirmed}`);
  });
  const pin = usePinChat(projectId, item.id);
  const onPin = (value: boolean) => {
    if (!isCreated(item.id)) return;
    void pin(value).then(
      (done) => {
        if (done) announce(value ? t`Pinned ${title}` : t`Unpinned ${title}`);
      },
      () => {
        announceError(value ? t`Couldn’t pin ${title}` : t`Couldn’t unpin ${title}`);
      },
    );
  };
  const place = { work: item.work?.id ?? null, pinned: item.isFavorite, after: [] as string[] };
  const onDelete = () => (replying ? setAsking(true) : deletes.delete(item.id, title, place));

  const preview = item.lastMessagePreview?.trim() || null;
  const hasNamedWork = Boolean(item.work?.title && item.work.title !== "No Work");
  const customAgent =
    item.agentName && item.agentName.toLowerCase() !== "general" ? item.agentName : null;
  const hasSecondaryLine = Boolean(preview || hasNamedWork || customAgent);
  const actionsAlwaysVisible = touch || menuOpen;

  return (
    <div data-chat-id={item.id}>
      <TitleEditSlot
        titleKey={`chat:${item.id}`}
        label={t`Rename chat`}
        failure={() => t`Couldn't rename this chat`}
        rename={rename}
        fieldClassName="flex min-w-0 flex-1 items-center"
        wrapField={(field) => (
          <div className="-mx-3 flex min-h-11 items-center gap-2.5 rounded-lg bg-ink-fill px-3 py-2">
            <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
              {item.isFavorite ? (
                <Pin aria-hidden className="size-3.5" />
              ) : (
                <MessageSquare aria-hidden className="size-3.5" />
              )}
            </span>
            {field}
          </div>
        )}
      >
        {({ start, triggerRef }) => (
          <div
            className={cn(
              "group relative -mx-3 flex items-start gap-2.5 rounded-lg px-3 py-2.5 transition-colors",
              role.hover,
              menuOpen && role.selected,
            )}
          >
            <a
              ref={triggerRef as React.Ref<HTMLAnchorElement>}
              data-list-item
              href={projectAddressHref({
                projectId,
                destination: { kind: "chat", chatId: item.id },
              })}
              title={chatState.state === "needs_you" ? needsYouLabel(chatState.reason) : undefined}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                onOpen(item.id);
              }}
              className="focus-ring flex min-w-0 flex-1 flex-col gap-1 rounded-sm outline-none"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex size-4 shrink-0 items-center justify-center">
                  {chatState.state === "working" || chatState.state === "needs_you" ? (
                    <ChatStateMark state={chatState.state} reason={chatState.reason} />
                  ) : item.isFavorite ? (
                    <Pin aria-hidden className={cn("size-3.5", role.secondary)} />
                  ) : (
                    <MessageSquare aria-hidden className={cn("size-3.5", role.secondary)} />
                  )}
                </span>
                <span className={cn("min-w-0 truncate font-medium text-foreground", role.row)}>
                  {title}
                </span>
                {showSharedMark ? (
                  <Users
                    role="img"
                    aria-label={t`Shared with space`}
                    className={cn("size-3.5 shrink-0", role.secondary)}
                  />
                ) : null}
                {chatState.toReview > 0 ? (
                  <span
                    title={plural(chatState.toReview, {
                      one: "# change to review",
                      other: "# changes to review",
                    })}
                    className="shrink-0 rounded-full bg-primary-tint px-1.5 py-0.5 text-xs font-medium text-primary tabular-nums"
                  >
                    <span aria-hidden>{chatState.toReview}</span>
                    <span className="sr-only">
                      {plural(chatState.toReview, {
                        one: "# change to review",
                        other: "# changes to review",
                      })}
                    </span>
                  </span>
                ) : null}
                {item.isLocalChangeLog ? (
                  <span className={cn("shrink-0", role.rowSecondary)}>
                    <Trans>Local</Trans>
                  </span>
                ) : null}
              </div>

              {hasSecondaryLine ? (
                <div className="flex min-w-0 items-center gap-2 pl-6">
                  {preview ? (
                    <p className={cn("min-w-0 flex-1 truncate", role.rowSecondary)}>{preview}</p>
                  ) : null}
                  {hasNamedWork && item.work ? (
                    <span
                      className={cn(
                        "inline-flex max-w-56 shrink-0 items-center rounded-md bg-ink-fill px-1.5 py-0.5 transition-colors group-hover:bg-ink-fill-strong",
                        role.rowSecondary,
                      )}
                    >
                      <WorkName work={{ ...item.work, name: item.work.title, projectId }} />
                    </span>
                  ) : null}
                  {customAgent ? (
                    <span className={cn("shrink-0", role.rowSecondary)}>{customAgent}</span>
                  ) : null}
                </div>
              ) : null}
            </a>

            <div className="relative flex shrink-0 items-center justify-end gap-1 pt-0.5">
              <span
                aria-hidden
                className={cn(
                  "shrink-0 tabular-nums transition-opacity duration-100",
                  role.rowSecondary,
                  !touch &&
                    (created || canMutateChat) &&
                    (menuOpen ? "opacity-0" : "group-hover:opacity-0 group-focus-within:opacity-0"),
                )}
              >
                {formatElapsed(item.lastActivityAt, now)}
              </span>
              {created || canMutateChat ? (
                <div
                  className={cn(
                    "flex shrink-0 items-center justify-end gap-0.5 transition-opacity duration-100",
                    touch
                      ? "opacity-100"
                      : actionsAlwaysVisible
                        ? "absolute right-0 opacity-100"
                        : "pointer-events-none absolute right-0 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100",
                  )}
                >
                  {created && !touch ? (
                    <IconButton
                      variant="quiet"
                      size="xs"
                      label={item.isFavorite ? t`Unpin ${title}` : t`Pin ${title}`}
                      onClick={() => onPin(!item.isFavorite)}
                    >
                      {item.isFavorite ? (
                        <PinOff aria-hidden className="size-3.5" />
                      ) : (
                        <Pin aria-hidden className="size-3.5" />
                      )}
                    </IconButton>
                  ) : null}
                  <OverflowMenu
                    dense
                    open={menuOpen}
                    onOpenChange={setMenuOpen}
                    onCloseAutoFocus={onCloseAutoFocus}
                    label={t`Actions for ${title}`}
                  >
                    {created && canMutateChat ? (
                      <DropdownMenuItem
                        onSelect={() =>
                          dispatch(() => {
                            if (isCreated(item.id)) start(title);
                          })
                        }
                      >
                        <Pencil aria-hidden className="size-3.5" />
                        <Trans>Rename</Trans>
                      </DropdownMenuItem>
                    ) : null}
                    {created ? (
                      <DropdownMenuItem onSelect={() => onPin(!item.isFavorite)}>
                        {item.isFavorite ? (
                          <PinOff aria-hidden className="size-3.5" />
                        ) : (
                          <Pin aria-hidden className="size-3.5" />
                        )}
                        {item.isFavorite ? <Trans>Unpin</Trans> : <Trans>Pin</Trans>}
                      </DropdownMenuItem>
                    ) : null}
                    {canMutateChat ? (
                      <>
                        {created ? <DropdownMenuSeparator /> : null}
                        <DropdownMenuItem variant="destructive" onSelect={() => dispatch(onDelete)}>
                          <Trash2 aria-hidden className="size-3.5" />
                          <span className="truncate">
                            <Trans>Delete “{title}”</Trans>
                          </span>
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </OverflowMenu>
                </div>
              ) : null}
            </div>
          </div>
        )}
      </TitleEditSlot>

      {refused?.threadId === item.id ? (
        <div className="px-3 pb-1.5">
          <RowWord
            tone="warning"
            word={<Trans>Retry</Trans>}
            label={t`Retry deleting ${title}`}
            sentence={t`Couldn't delete`}
            onAction={() => deletes.delete(item.id, title, place)}
          />
        </div>
      ) : null}

      {asking ? (
        <div className="px-3 pb-1.5">
          <AskOnce
            sentence={t`Still replying`}
            keep={t`Keep`}
            confirm={t`Delete`}
            touch={touch}
            onKeep={() => setAsking(false)}
            onConfirm={() => {
              setAsking(false);
              deletes.delete(item.id, title, place);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
