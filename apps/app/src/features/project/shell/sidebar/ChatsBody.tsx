import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type ChatState,
  NEUTRAL_CHAT_STATE,
  type ProjectChatHelper,
  type ProjectChatItem,
} from "@meridian/contracts/protocol";
import type { ThreadVisibility } from "@meridian/contracts/threads";
import { Pencil, Pin, PinOff, Trash2, Users } from "lucide-react";
import { memo, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import { announce, announceError } from "@/client/announcements";
import { usePinChat, useRenameChat } from "@/client/query/chat-commands";
import { useThreadSnapshotCache } from "@/client/query/thread-snapshot-query";
import { useProjectChatFeed } from "@/client/query/useProjectChatFeed";
import { useSpaceMembers, useSpaceRole } from "@/client/query/useSpaceSharing";
import { useCheckThreadCreated, useIsThreadCreated } from "@/client/stores";
import { AskOnce } from "@/components/app/AskOnce";
import { ChatFeedList } from "@/components/app/ChatFeedList";
import { ChatStateMark, needsYouLabel } from "@/components/app/ChatStateMark";
import { RowWord, withGone } from "@/components/app/RowWord";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  useMenuActionDispatch,
} from "@/components/ui/dropdown-menu";
import { ListRow, ListRowField } from "@/components/ui/list-row";
import { ListSection } from "@/components/ui/list-section";
import { OverflowMenu } from "@/components/ui/overflow-menu";
import { SettledSearchField } from "@/components/ui/search-field";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import { lastInputWasKeyboard, moveFocus } from "@/lib/focus-follow";
import { displayThreadTitle } from "@/lib/thread-title";
import { cn } from "@/lib/utils";
import { useSectionFold } from "../../context/use-tree-expansion";
import { TitleEditSlot } from "../TitleEditSlot";
import { useChatDeleteState } from "./ChatDeleteProvider";
import type { ChatDeleteNotice, ChatDeleteRefusal, ChatDeletes, ChatPlace } from "./chat-deletes";
import { SourcePane } from "./SourcePane";
import { useChatGroups } from "./use-chat-groups";

type Feed = ReturnType<typeof useProjectChatFeed>;
const chatSelector = (id: string) => `[data-chat-id="${CSS.escape(id)}"]`;

function placeOf(chat: RowChat, pinned: boolean): ChatPlace {
  const list = document.querySelector(chatSelector(chat.id))?.closest("[data-chat-list]");
  const ids = [...(list?.querySelectorAll<HTMLElement>("[data-chat-id]") ?? [])].map(
    (each) => each.dataset.chatId ?? "",
  );
  const work = chat.workId !== undefined ? chat.workId : (chat.work?.id ?? null);
  return { work, pinned, after: ids.slice(0, ids.indexOf(chat.id)).reverse() };
}

type RowContext = {
  projectId: string;
  accountId: string;
  canEditSpace: boolean;
  isOwner: boolean;
  multiMember: boolean;
  deletes: ChatDeletes;
  refused: ChatDeleteRefusal | null;
  touch: boolean;
  onOpenChat: (threadId: string) => void;
  /** The chat's row moved to another list (pinned, unpinned) and should keep focus. */
  onMoved: (threadId: string, pinned: boolean) => void;
};

export function ChatsBody({
  projectId,
  scopeWorkId,
  noWorkId,
  currentThreadId,
  onOpenChat,
  onNewChat,
}: {
  projectId: string;
  scopeWorkId: string | null;
  noWorkId: string | null;
  currentThreadId: string | null;
  onOpenChat: (threadId: string) => void;
  onNewChat: () => void;
}) {
  const openThreadSnap = useThreadSnapshotCache(currentThreadId);
  const openThread = openThreadSnap?.data?.thread ?? null;
  const othersFold = useSectionFold(projectId, "chats", "others", false);
  const effectiveScopeWorkId = scopeWorkId ?? noWorkId;
  const openPrimary = openThread?.kind === "primary" ? openThread : null;
  const openInOtherWork =
    openPrimary !== null && (openPrimary.workId ?? noWorkId) !== effectiveScopeWorkId;
  const {
    scopedFeed,
    othersFeed,
    othersHasChats,
    groups,
    pinnedIds,
    settled: listsSettled,
  } = useChatGroups(projectId, scopeWorkId, noWorkId, {
    othersOpen: othersFold.open,
    openOtherActive: openInOtherWork,
  });
  const accountId = useAccountId();
  const { canEditSpace, isOwner } = useSpaceRole(projectId);
  const { memberCount } = useSpaceMembers(projectId);
  const multiMember = memberCount > 1;
  const [search, setSearch] = useState<string | null>(null);
  const { deletes, notice, refused } = useChatDeleteState();
  const touch = useCoarsePointer();
  const root = useRef<HTMLDivElement>(null);
  const openChat = useRef(onOpenChat);
  openChat.current = onOpenChat;
  const ctx = useMemo<RowContext>(
    () => ({
      projectId,
      accountId,
      canEditSpace,
      isOwner,
      multiMember,
      deletes,
      refused,
      touch,
      onOpenChat: (id) => {
        deletes.dismiss();
        openChat.current(id);
      },
      onMoved: (id, pinned) => {
        const active = document.activeElement;
        if (active === document.body || active?.closest(chatSelector(id))) {
          setFocusRow({ id, pinned });
        }
      },
    }),
    [projectId, accountId, canEditSpace, isOwner, multiMember, deletes, refused, touch],
  );
  const undo = () => {
    if (!notice) return;
    void deletes.undo().then((restored) => {
      if (restored) setFocusRow({ id: notice.threadId });
    });
  };
  const scoped = chatLists(`${projectId}:scoped`);
  const others = chatLists(`${projectId}:others`);
  const home =
    notice && (notice.place.work ?? noWorkId) === (scopeWorkId ?? noWorkId) ? scoped : others;
  const deleted: DeletedChat = notice
    ? {
        notice,
        list: search ? SEARCH_LIST : notice.place.pinned ? home.pinned : home.page,
        row: () => (
          <DeletedRow
            key={notice.id}
            notice={notice}
            takeFocus={() => deletes.takeFocus(notice.id)}
            onUndo={undo}
          />
        ),
      }
    : null;
  const row = (chat: RowChat, nested = false) => {
    const chatState: ChatState = groups.states.get(chat.id) ?? chat.chatState ?? NEUTRAL_CHAT_STATE;
    return (
      <ChatRow
        key={chat.id}
        ctx={ctx}
        chat={chat}
        chatState={chatState}
        replying={chatState.state === "working"}
        pinned={pinnedIds.has(chat.id)}
        current={chat.id === currentThreadId}
        nested={nested}
      />
    );
  };
  const [focusRow, setFocusRow] = useState<{ id: string; pinned?: boolean } | null>(null);
  useEffect(() => {
    if (!focusRow) return;
    const drop = (event: FocusEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(chatSelector(focusRow.id))) {
        setFocusRow(null);
      }
    };
    document.addEventListener("focusin", drop);
    return () => document.removeEventListener("focusin", drop);
  }, [focusRow]);
  useEffect(() => {
    if (!focusRow) return;
    const rows = [
      ...(root.current?.querySelectorAll<HTMLElement>(
        `${chatSelector(focusRow.id)} [data-list-item]`,
      ) ?? []),
    ];
    const row = rows.find(
      (item) =>
        focusRow.pinned === undefined ||
        (item.closest("[data-pinned-list]") !== null) === focusRow.pinned,
    );
    if (!row && (rows.length > 0 || !listsSettled)) return;
    setFocusRow(null);
    const target = row ?? root.current?.querySelector<HTMLElement>("input");
    if (target) moveFocus(target, { ring: lastInputWasKeyboard() });
  });

  const withHelpers = (chat: RowChat) => (
    <div key={chat.id}>
      {row(chat)}
      {chat.runningHelpers?.map((helper) => row(helper, true))}
    </div>
  );
  const othersHoldUndo = deleted !== null && Object.values(others).includes(deleted.list);
  const openOther: RowChat | null = openInOtherWork
    ? (groups.othersPinned.find((chat) => chat.id === currentThreadId) ??
      groups.others.find((chat) => chat.id === currentThreadId) ??
      openPrimary)
    : null;
  const openScopedFallback: RowChat | null =
    openPrimary !== null && !openInOtherWork ? openPrimary : null;

  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col">
      <SourcePane
        label={t`Chats`}
        search={<SettledSearchField label={t`Find a chat`} value={search} onSettle={setSearch} />}
        actions={
          canEditSpace ? (
            <Button
              variant="quiet"
              size="xs"
              onClick={() => {
                deletes.dismiss();
                onNewChat();
              }}
            >
              <Trans>New chat</Trans>
            </Button>
          ) : undefined
        }
      >
        {search ? (
          <section aria-label={t`Results`} className="px-2 pt-2">
            <SearchResults projectId={projectId} search={search} row={row} deleted={deleted} />
          </section>
        ) : (
          <>
            <div className="px-2 pt-1">
              <ServerPagedChats
                key={scopeWorkId ?? noWorkId}
                feed={scopedFeed}
                pinned={groups.pinned}
                chats={groups.scoped}
                openId={currentThreadId}
                openFallback={openScopedFallback}
                render={withHelpers}
                deleted={deleted}
                list={`${projectId}:scoped`}
                empty={<Trans>No chats here yet.</Trans>}
              />
            </div>
            {scopedFeed.data && (othersHasChats || othersHoldUndo) ? (
              <ListSection
                label={t`Other chats`}
                fold={othersFold}
                foldedMark={
                  groups.othersState === "your_turn" ? null : (
                    <ChatStateMark state={groups.othersState} />
                  )
                }
              >
                <ServerPagedChats
                  key={scopeWorkId ?? noWorkId}
                  feed={othersFeed}
                  pinned={groups.othersPinned}
                  chats={groups.others}
                  openId={currentThreadId}
                  openFallback={openOther}
                  render={withHelpers}
                  deleted={deleted}
                  list={`${projectId}:others`}
                />
              </ListSection>
            ) : null}
            {scopedFeed.data && !othersFold.open && (openOther || othersHoldUndo) ? (
              <div className="px-2" data-chat-list={others.page}>
                {withDeleted(
                  others.page,
                  openOther ? [openOther] : [],
                  othersHoldUndo ? { ...deleted, list: others.page } : null,
                  withHelpers,
                )}
              </div>
            ) : null}
          </>
        )}
      </SourcePane>
    </div>
  );
}

type DeletedChat = { notice: ChatDeleteNotice; list: string; row: () => ReactNode } | null;

const SEARCH_LIST = "chats:search";

const chatLists = (listKey: string) => ({
  pinned: `chats:${listKey}:pinned`,
  page: `chats:${listKey}`,
});

function withDeleted<T extends RowChat>(
  list: string,
  chats: readonly T[],
  deleted: DeletedChat,
  render: (chat: T) => ReactNode,
): ReactNode[] {
  const gone =
    deleted?.list === list
      ? [{ key: deleted.notice.threadId, row: deleted, after: deleted.notice.place.after }]
      : [];
  return withGone(chats, chatKey, gone).map((item) =>
    item.gone ? item.row.row() : render(item.row),
  );
}

const chatKey = (chat: RowChat) => chat.id;

function ServerPagedChats({
  feed,
  list: listKey,
  pinned,
  chats,
  openId,
  openFallback,
  render,
  deleted,
  empty,
}: {
  feed: Feed;
  pinned: readonly ProjectChatItem[];
  chats: readonly ProjectChatItem[];
  openId: string | null;
  openFallback: RowChat | null;
  render: (chat: RowChat) => ReactNode;
  deleted: DeletedChat;
  list: string;
  empty?: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const focusFrom = useRef<number | null>(null);
  const totalLoaded = pinned.length + chats.length;
  useEffect(() => {
    const from = focusFrom.current;
    if (from === null || totalLoaded <= from) return;
    focusFrom.current = null;
    const added = list.current?.querySelectorAll<HTMLElement>("[data-paged-chat]")[from];
    const control = added?.querySelector<HTMLElement>("[data-list-item]");
    if (control) moveFocus(control, { ring: lastInputWasKeyboard() });
  }, [totalLoaded]);
  const inLoaded =
    openId !== null &&
    (pinned.some((chat) => chat.id === openId) || chats.some((chat) => chat.id === openId));
  const openPastPage = !inLoaded && openFallback !== null ? openFallback : null;
  const { pinned: pinnedKey, page: pageKey } = chatLists(listKey);
  const pinnedRows = withDeleted(pinnedKey, pinned, deleted, (chat) => (
    <div key={chat.id} data-paged-chat>
      {render(chat)}
    </div>
  ));
  const pageRows = withDeleted(pageKey, chats, deleted, (chat) => (
    <div key={chat.id} data-paged-chat>
      {render(chat)}
    </div>
  ));
  const isEmpty = pinnedRows.length === 0 && pageRows.length === 0 && !openPastPage;
  return (
    <div ref={list} aria-busy={feed.isFetchingNextPage || undefined}>
      <ChatFeedList
        feed={feed}
        isEmpty={isEmpty}
        empty={empty}
        onLoadMore={() => {
          focusFrom.current = totalLoaded;
        }}
      >
        {pinnedRows.length > 0 ? (
          <div data-pinned-list data-chat-list={pinnedKey}>
            {pinnedRows}
          </div>
        ) : null}
        <div data-chat-list={pageKey}>
          {pageRows}
          {openPastPage ? render(openPastPage) : null}
        </div>
      </ChatFeedList>
    </div>
  );
}

function SearchResults({
  projectId,
  search,
  row,
  deleted,
}: {
  projectId: string;
  search: string;
  row: (chat: RowChat) => ReactNode;
  deleted: DeletedChat;
}) {
  const feed = useProjectChatFeed(projectId, { search });
  const rows = withDeleted(SEARCH_LIST, feed.items, deleted, row);
  return (
    <div
      aria-busy={feed.isFetching || undefined}
      data-chat-list={SEARCH_LIST}
      className={cn("transition-opacity", feed.isPlaceholderData && "opacity-60")}
    >
      <ChatFeedList
        feed={feed}
        isEmpty={rows.length === 0}
        empty={<Trans>No chats match “{search}”.</Trans>}
      >
        {rows}
      </ChatFeedList>
    </div>
  );
}

function DeletedRow({
  notice,
  takeFocus,
  onUndo,
}: {
  notice: ChatDeleteNotice;
  takeFocus: () => boolean;
  onUndo: () => void;
}) {
  const { title, keptWith } = notice;
  const failed = notice.status === "failed";
  return (
    <div data-chat-delete-notice={notice.threadId}>
      <ListRow
        gone
        title={title}
        notice={
          keptWith ? (
            <RowWord
              tone="note"
              word={<Trans>With {keptWith}</Trans>}
              sentence={t`Comes back when ${keptWith} is restored`}
            />
          ) : (
            <RowWord
              focus={{ take: takeFocus }}
              word={failed ? <Trans>Retry</Trans> : <Trans>Undo</Trans>}
              tone={failed ? "warning" : "action"}
              label={failed ? t`Retry restoring ${title}` : t`Undo delete of ${title}`}
              sentence={failed ? t`Couldn't restore` : t`Deleted just now`}
              pending={notice.status === "restoring"}
              onAction={onUndo}
            />
          )
        }
      />
    </div>
  );
}

type RowChat = {
  id: string;
  title: string | null;
  workId?: string | null;
  work?: { id: string } | null;
  isLocalChangeLog?: boolean;
  visibility?: ThreadVisibility;
  userId?: string;
  chatState?: ChatState;
  runningHelpers?: readonly ProjectChatHelper[];
};

const ChatRow = memo(function ChatRow({
  ctx: {
    projectId,
    accountId,
    canEditSpace,
    isOwner,
    multiMember,
    deletes,
    refused,
    touch,
    onOpenChat,
    onMoved,
  },
  chat,
  chatState,
  replying,
  pinned,
  current,
  nested,
}: {
  ctx: RowContext;
  chat: RowChat;
  chatState: ChatState;
  replying: boolean;
  pinned: boolean;
  current: boolean;
  nested: boolean;
}) {
  const created = useIsThreadCreated(chat.id);
  const isCreated = useCheckThreadCreated();
  const title = displayThreadTitle(chat.title);
  const canMutateChat = canEditSpace && (!chat.userId || chat.userId === accountId || isOwner);
  const showSharedMark = multiMember && chat.visibility === "space";
  const [menuOpen, setMenuOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const { dispatch, onCloseAutoFocus } = useMenuActionDispatch();
  const rename = useRenameChat(projectId, chat.id, (confirmed) => {
    announce(t`Renamed to ${confirmed}`);
  });
  const pin = usePinChat(projectId, chat.id);
  const onPin = (value: boolean) => {
    if (!isCreated(chat.id)) return;
    void pin(value).then(
      (done) => {
        if (done) announce(value ? t`Pinned ${title}` : t`Unpinned ${title}`);
      },
      () => {
        announceError(value ? t`Couldn’t pin ${title}` : t`Couldn’t unpin ${title}`);
        onMoved(chat.id, !value);
      },
    );
    onMoved(chat.id, value);
  };
  const onDelete = () =>
    replying ? setAsking(true) : deletes.delete(chat.id, title, placeOf(chat, pinned));
  return (
    <div data-chat-id={chat.id}>
      <TitleEditSlot
        titleKey={`chat:${chat.id}`}
        label={t`Rename chat`}
        failure={() => t`Couldn't rename this chat`}
        rename={rename}
        fieldClassName="flex min-w-0 flex-1 items-center"
        wrapField={(field) => (
          <ListRowField depth={nested ? 1 : 0} icon={pinned ? Pin : undefined}>
            {field}
          </ListRowField>
        )}
      >
        {({ start, triggerRef }) => (
          <ListRow
            ref={triggerRef}
            onOpen={() => onOpenChat(chat.id)}
            current={current ? "page" : false}
            depth={nested ? 1 : 0}
            revealActions={!touch && !menuOpen}
            icon={pinned ? Pin : undefined}
            title={title}
            meta={chat.isLocalChangeLog ? <Trans>Local</Trans> : undefined}
            controlProps={
              chatState.state === "needs_you"
                ? { title: needsYouLabel(chatState.reason) }
                : undefined
            }
            trailing={
              chatState.toReview === 0 &&
              chatState.state === "your_turn" &&
              !showSharedMark ? null : (
                <span className="inline-flex items-center gap-1.5">
                  {showSharedMark ? (
                    <Users
                      role="img"
                      aria-label={t`Shared with space`}
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                  ) : null}
                  {chatState.toReview > 0 ? (
                    <span
                      title={plural(chatState.toReview, {
                        one: "# change to review",
                        other: "# changes to review",
                      })}
                      className="text-[11px] font-medium text-muted-foreground tabular-nums"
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
                  <ChatStateMark state={chatState.state} reason={chatState.reason} />
                </span>
              )
            }
            notice={
              refused?.threadId === chat.id ? (
                <RowWord
                  tone="warning"
                  word={<Trans>Retry</Trans>}
                  label={t`Retry deleting ${title}`}
                  sentence={t`Couldn't delete`}
                  onAction={() => deletes.delete(chat.id, title, placeOf(chat, pinned))}
                />
              ) : null
            }
            actions={
              created || canMutateChat ? (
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
                          if (isCreated(chat.id)) start(title);
                        })
                      }
                    >
                      <Pencil aria-hidden />
                      <span>{t`Rename`}</span>
                    </DropdownMenuItem>
                  ) : null}
                  {created ? (
                    <DropdownMenuItem onSelect={() => dispatch(() => onPin(!pinned))}>
                      {pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
                      <span>{pinned ? t`Unpin` : t`Pin`}</span>
                    </DropdownMenuItem>
                  ) : null}
                  {canMutateChat ? (
                    <>
                      {created ? <DropdownMenuSeparator /> : null}
                      <DropdownMenuItem variant="destructive" onSelect={() => dispatch(onDelete)}>
                        <Trash2 aria-hidden />
                        <span>{t`Delete`}</span>
                      </DropdownMenuItem>
                    </>
                  ) : null}
                </OverflowMenu>
              ) : null
            }
            below={
              asking ? (
                <AskOnce
                  className="px-1.5 pb-1"
                  touch={touch}
                  sentence={t`Stop and delete?`}
                  keep={t`Keep`}
                  confirm={t`Delete`}
                  returnFocus={() =>
                    document.querySelector<HTMLElement>(`${chatSelector(chat.id)} [data-list-item]`)
                  }
                  onKeep={() => setAsking(false)}
                  onConfirm={() => {
                    setAsking(false);
                    deletes.delete(chat.id, title, placeOf(chat, pinned));
                  }}
                />
              ) : null
            }
          />
        )}
      </TitleEditSlot>
    </div>
  );
});
