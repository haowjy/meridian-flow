import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ProjectChatItem } from "@meridian/contracts/protocol";
import { Lightbulb, ListTree, MessageSquare, PenLine, Pin, Search, Users } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { effectiveChatState, usePendingSendThreadIds } from "@/client/query/chat-state";
import { useProjectChatFeed } from "@/client/query/useProjectChatFeed";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { useWorks } from "@/client/query/useWorks";
import { ChatFeedList } from "@/components/app/ChatFeedList";
import { ChatStateMark, needsYouLabel } from "@/components/app/ChatStateMark";
import { WorkName } from "@/components/app/WorkName";
import { IconButton } from "@/components/ui/icon-button";
import { MatchSnippet } from "@/components/ui/match-snippet";
import { Picker, PickerResults } from "@/components/ui/picker";
import { role } from "@/components/ui/roles";
import { SettledSearchField } from "@/components/ui/search-field";
import { ChatColumn } from "@/features/chat/ChatColumn";
import { CreationComposer } from "@/features/chat/CreationComposer";
import type { ComposerHandle } from "@/features/chat/composer";
import { useChatPaneDrop } from "@/features/chat/use-chat-pane-drop";
import { focusMain } from "@/features/editor/focus-on-open";
import { MainSurface } from "@/features/editor/MainSurface";
import { useClock } from "@/hooks/use-clock";
import { formatElapsed } from "@/lib/relative-time";
import { displayThreadTitle } from "@/lib/thread-title";
import { cn } from "@/lib/utils";
import { useChatNavigation } from "../routing/chat-navigation";
import { projectAddressHref } from "../routing/project-address";
import { useSpaceKeys } from "../routing/space-keys";

const CONTINUE_LIMIT = 5;

export function ChatHome({ projectId }: { projectId: string }) {
  return (
    <MainSurface joined className="flex min-h-0 flex-1 flex-col">
      <ChatHomeContent projectId={projectId} />
    </MainSurface>
  );
}

function ChatHomeContent({ projectId }: { projectId: string }) {
  const chat = useChatNavigation();
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const feed = useProjectChatFeed(projectId, { search });
  const { noWork } = useWorks(projectId);
  const noWorkId = noWork?.id ?? null;
  const now = useClock(60_000);
  const { canEditSpace } = useSpaceRole(projectId);
  const pendingSends = usePendingSendThreadIds();
  const composerRef = useRef<ComposerHandle>(null);
  const paneDrop = useChatPaneDrop({ enabled: canEditSpace, composerRef });

  const openSearch = () => {
    setSearchOpen(true);
    requestAnimationFrame(() => searchInputRef.current?.focus());
  };
  const closeSearch = () => {
    setSearch(null);
    setSearchOpen(false);
    requestAnimationFrame(() => searchTriggerRef.current?.focus());
  };

  const visible = useMemo(
    () => (search ? feed.items : feed.items.slice(0, CONTINUE_LIMIT)),
    [feed.items, search],
  );
  const showShelf = searchOpen || Boolean(search) || feed.isError || visible.length > 0;
  const shelfFeed = search ? feed : { ...feed, hasNextPage: false, isFetchNextPageError: false };

  const openChat = (chatId: string) => {
    focusMain();
    void chat.openChat(chatId);
  };

  return (
    <section
      aria-label={t`Chat home`}
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
      {...paneDrop.dropProps}
    >
      <ChatColumn className="flex min-h-0 flex-1 flex-col pt-6">
        {/* The shelf's 16rem basis is the five-row Recent list: tall panes centre composer and
            list, and short ones give up this space before the list. */}
        <div aria-hidden className="min-h-0 flex-1" />

        {canEditSpace ? (
          <>
            <h1 className="mb-5 shrink-0 px-(--chat-card-pad-x) text-center text-balance text-2xl font-medium tracking-tight text-foreground">
              <Trans>Ready to help you write</Trans>
            </h1>
            <div className="shrink-0">
              <CreationComposer
                ref={composerRef}
                projectId={projectId}
                newChatFocusRequestId={chat.newChatFocusRequestId}
                onNewChatFocusHandled={chat.consumeNewChatFocusRequest}
              />
              <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2 px-4 sm:px-6">
                <StarterPromptPills
                  onSelect={(prompt) => {
                    composerRef.current?.appendText(prompt);
                    composerRef.current?.focus("end");
                  }}
                />
              </div>
            </div>
          </>
        ) : (
          <h1 className="sr-only">
            <Trans>Chat home</Trans>
          </h1>
        )}

        {showShelf ? (
          <div
            className={cn(
              "flex min-h-0 w-full flex-[1_1_16rem] flex-col px-4 sm:px-6",
              canEditSpace && "mt-7",
            )}
          >
            <Picker
              busy={feed.isFetching}
              label={t`Recent chats`}
              onEscape={searchOpen ? closeSearch : undefined}
            >
              <div className="mb-1.5 flex h-7 shrink-0 items-center justify-between gap-2 coarse:h-11">
                <h2 className={cn(role.subgroupLabel, searchOpen && "hidden sm:block")}>
                  {search ? <Trans>Results</Trans> : <Trans>Recent</Trans>}
                </h2>
                {searchOpen ? (
                  <SettledSearchField
                    ref={searchInputRef}
                    size="xs"
                    listItem
                    value={search}
                    onSettle={setSearch}
                    onDismiss={closeSearch}
                    label={t`Find a chat`}
                    className="min-w-0 flex-1 sm:w-56 sm:flex-none"
                  />
                ) : (
                  <IconButton
                    ref={searchTriggerRef}
                    variant="quiet"
                    size="xs"
                    label={t`Find a chat`}
                    onClick={openSearch}
                  >
                    <Search aria-hidden className="size-3.5" />
                  </IconButton>
                )}
              </div>

              <PickerResults
                bound="fill"
                stale={feed.isPlaceholderData}
                className="-mx-2.5 px-2.5 pb-[calc(1.5rem+env(safe-area-inset-bottom))]"
              >
                <ChatFeedList
                  feed={shelfFeed}
                  mode="picker-section"
                  isEmpty={visible.length === 0}
                  empty={search ? <Trans>No chats match “{search}”.</Trans> : undefined}
                >
                  {visible.map((item) => (
                    <li key={item.id}>
                      <ContinueChatRow
                        item={item}
                        projectId={projectId}
                        noWorkId={noWorkId}
                        now={now}
                        chatState={effectiveChatState(item.chatState, pendingSends.has(item.id))}
                        onOpen={openChat}
                      />
                    </li>
                  ))}
                </ChatFeedList>
              </PickerResults>
            </Picker>
          </div>
        ) : !canEditSpace && !feed.isPending ? (
          <>
            <div className="flex shrink-0 flex-col items-center justify-center text-center">
              <MessageSquare aria-hidden className={cn("mb-3 size-6", role.secondary)} />
              <p className={cn("font-medium text-foreground", role.row)}>
                <Trans>No chats yet</Trans>
              </p>
            </div>
            <div aria-hidden className="min-h-0 flex-1 pb-6" />
          </>
        ) : (
          <div aria-hidden className={cn("min-h-0 flex-[1_1_16rem]", canEditSpace && "mt-7")} />
        )}
      </ChatColumn>
    </section>
  );
}

function StarterPromptPills({ onSelect }: { onSelect: (prompt: string) => void }) {
  const starters = [
    {
      id: "brainstorm",
      icon: Lightbulb,
      label: t`Brainstorm a scene`,
      prompt: t`Help me brainstorm a scene where `,
    },
    {
      id: "outline",
      icon: ListTree,
      label: t`Outline a chapter`,
      prompt: t`Let's outline the next chapter: `,
    },
    {
      id: "character",
      icon: Users,
      label: t`Flesh out a character`,
      prompt: t`Help me develop a character: `,
    },
    {
      id: "critique",
      icon: PenLine,
      label: t`Critique a draft`,
      prompt: t`Read my latest chapter and tell me what's working and what's dragging.`,
    },
  ];
  return (
    <>
      {starters.map(({ id, icon: Icon, label, prompt }) => (
        <button
          key={id}
          type="button"
          onClick={() => onSelect(prompt)}
          className="focus-ring inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border-subtle bg-card/70 px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-border hover:bg-ink-fill hover:text-foreground"
        >
          <Icon aria-hidden className="size-3.5 shrink-0" />
          <span>{label}</span>
        </button>
      ))}
    </>
  );
}

function ContinueChatRow({
  item,
  projectId,
  noWorkId,
  now,
  chatState,
  onOpen,
}: {
  item: ProjectChatItem;
  projectId: string;
  noWorkId: string | null;
  now: number;
  chatState: ReturnType<typeof effectiveChatState>;
  onOpen: (chatId: string) => void;
}) {
  const title = displayThreadTitle(item.title);
  const keys = useSpaceKeys();
  const hasNamedWork = Boolean(item.work && noWorkId && item.work.id !== noWorkId);

  return (
    <a
      data-list-item
      href={projectAddressHref(
        {
          projectId,
          destination: { kind: "chat", chatId: item.id },
        },
        keys,
      )}
      title={chatState.state === "needs_you" ? needsYouLabel(chatState.reason) : undefined}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onOpen(item.id);
      }}
      className={cn(
        "focus-ring -mx-2.5 flex items-start gap-2.5 rounded-lg px-2.5 py-2 transition-colors outline-none",
        role.hover,
      )}
    >
      <span className="flex h-5 w-4 shrink-0 items-center justify-center">
        {chatState.state === "working" || chatState.state === "needs_you" ? (
          <ChatStateMark state={chatState.state} reason={chatState.reason} />
        ) : item.isFavorite ? (
          <Pin aria-hidden className={cn("size-3.5", role.secondary)} />
        ) : (
          <MessageSquare aria-hidden className={cn("size-3.5", role.secondary)} />
        )}
      </span>

      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("truncate text-foreground", role.row)}>{title}</span>
        {item.match ? (
          <span className={cn("truncate", role.rowSecondary)}>
            <MatchSnippet {...item.match} />
          </span>
        ) : null}
      </span>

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

      {hasNamedWork && item.work ? (
        <span
          className={cn(
            "hidden max-w-44 shrink-0 truncate rounded-md bg-ink-fill px-1.5 py-0.5 sm:inline-block",
            role.rowSecondary,
          )}
        >
          <WorkName work={{ ...item.work, name: item.work.title, projectId }} />
        </span>
      ) : null}

      <span aria-hidden className={cn("shrink-0 leading-5 tabular-nums", role.rowSecondary)}>
        {formatElapsed(item.lastActivityAt, now)}
      </span>
    </a>
  );
}
