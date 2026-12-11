import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ProjectChatItem } from "@meridian/contracts/protocol";
import { MessageSquarePlus, Pencil, Plus } from "lucide-react";
import { type RefObject, useMemo, useRef, useState } from "react";
import { useProjectChatFeed } from "@/client/query/useProjectChatFeed";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { useDensityPopoverCollisionProps } from "@/components/ui/density-popover-collision";
import { dropdownSurfaceVariants } from "@/components/ui/dropdown-presentation";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { ChooserMark } from "@/components/ui/marks";
import { Picker, PickerResults, PickerSearch, PickerSection } from "@/components/ui/picker";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { role } from "@/components/ui/roles";
import { DEFAULT_AGENT_NAME } from "@/features/agents/constants";
import { PaneTitle } from "@/features/project/PaneTitle";
import { useChatNavigation } from "@/features/project/routing/chat-navigation";
import { titleChipClass } from "@/features/project/shell/tab-chip";
import { useClock } from "@/hooks/use-clock";
import { formatElapsed } from "@/lib/relative-time";
import { displayThreadTitle } from "@/lib/thread-title";
import { cn } from "@/lib/utils";

import { shouldShowThreadSearch } from "./thread-switcher";

export function ThreadSwitcherPopover({
  projectId,
  activeThreadId,
  title,
  onRename,
  triggerRef,
}: {
  projectId: string;
  activeThreadId: string | null;
  title: string;
  onRename?: () => void;
  triggerRef?: RefObject<HTMLButtonElement | null>;
}) {
  const { openChat: onSelectThread, openNewChat } = useChatNavigation();
  const densityPopoverCollisionProps = useDensityPopoverCollisionProps();
  const contentRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusHandoff = useRef(false);
  const now = useClock(30_000);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const search = query.trim();
  const feed = useProjectChatFeed(projectId, false, search || null, null, { enabled: open });

  const { workGroups, ungrouped, showGroupHeaders } = useMemo(() => {
    const byWork = new Map<string, { id: string; name: string; items: ProjectChatItem[] }>();
    const noWork: ProjectChatItem[] = [];
    for (const item of feed.items) {
      if (item.work) {
        let group = byWork.get(item.work.id);
        if (!group) {
          group = { id: item.work.id, name: item.work.title || t`Untitled work`, items: [] };
          byWork.set(item.work.id, group);
        }
        group.items.push(item);
      } else {
        noWork.push(item);
      }
    }
    const groups = [...byWork.values()];
    return {
      workGroups: groups,
      ungrouped: noWork,
      showGroupHeaders: groups.length + (noWork.length > 0 ? 1 : 0) > 1,
    };
  }, [feed.items]);

  const showSearch =
    Boolean(search) || feed.hasNextPage || shouldShowThreadSearch(feed.items.length);

  const changeOpen = (nextOpen: boolean) => {
    if (nextOpen) focusHandoff.current = false;
    setOpen(nextOpen);
    if (!nextOpen) setQuery("");
  };

  const selectThread = (threadId: string) => {
    focusHandoff.current = threadId !== activeThreadId;
    changeOpen(false);
    void onSelectThread(threadId);
  };

  const startRename = () => {
    focusHandoff.current = true;
    changeOpen(false);
    onRename?.();
  };

  const threadRow = (thread: ProjectChatItem) => {
    const active = thread.id === activeThreadId;
    return (
      <li key={thread.id}>
        <ListRow
          density="menu"
          current={active ? "page" : false}
          onOpen={() => selectThread(thread.id)}
          title={displayThreadTitle(thread.title)}
          meta={
            <>
              <span className="font-medium">
                <span className="sr-only">
                  <Trans>Agent:</Trans>{" "}
                </span>
                {thread.agentName ?? DEFAULT_AGENT_NAME}
              </span>{" "}
              {formatElapsed(thread.lastActivityAt, now)}
            </>
          }
          actions={
            active && onRename ? (
              <IconButton size="xs" label={t`Rename chat`} onClick={startRename} className="mr-1">
                <Pencil aria-hidden />
              </IconButton>
            ) : null
          }
        />
      </li>
    );
  };

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          aria-label={t`Switch chat, currently ${title}`}
          aria-expanded={open}
          aria-haspopup="dialog"
          className={cn("focus-ring text-left", titleChipClass("quiet"))}
        >
          <PaneTitle className="min-w-0 flex-1">{title}</PaneTitle>
          <ChooserMark />
        </button>
      </PopoverTrigger>
      <PopoverContent
        {...densityPopoverCollisionProps}
        ref={contentRef}
        align="start"
        className={dropdownSurfaceVariants({ measure: "catalog" })}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const content = contentRef.current;
          const currentRow = content?.querySelector<HTMLElement>('[aria-current="page"]');
          (
            searchRef.current ??
            currentRow ??
            content?.querySelector<HTMLElement>("[data-list-item]")
          )?.focus();
          currentRow?.scrollIntoView({ block: "nearest" });
        }}
        onCloseAutoFocus={(event) => {
          if (focusHandoff.current) event.preventDefault();
          focusHandoff.current = false;
        }}
      >
        <Picker label={t`Switch chat`} busy={feed.isFetching}>
          {showSearch ? (
            <PickerSearch
              ref={searchRef}
              value={query}
              onChange={setQuery}
              label={t`Search chats`}
              action={
                <IconButton
                  variant="default"
                  size="sm"
                  label={t`New chat`}
                  onClick={() => {
                    focusHandoff.current = true;
                    changeOpen(false);
                    void openNewChat();
                  }}
                  className="shrink-0"
                >
                  <MessageSquarePlus aria-hidden />
                </IconButton>
              }
            />
          ) : (
            <PickerSection>
              <li>
                <ListRow
                  density="menu"
                  leading={<Plus className="text-muted-foreground" aria-hidden />}
                  title={<Trans>New chat</Trans>}
                  onOpen={() => {
                    focusHandoff.current = true;
                    changeOpen(false);
                    void openNewChat();
                  }}
                />
              </li>
            </PickerSection>
          )}
          <PickerResults stale={feed.isPlaceholderData}>
            {feed.isPending && !feed.data ? (
              <ListLine density="menu" status>
                <Trans>Loading…</Trans>
              </ListLine>
            ) : feed.isError && !feed.data ? (
              <InlineErrorRow
                message={<Trans>Couldn't load chats.</Trans>}
                onRetry={() => void feed.refetch()}
              />
            ) : feed.items.length === 0 ? (
              <ListLine density="menu">
                {search ? <Trans>No chats match “{search}”.</Trans> : <Trans>No chats yet.</Trans>}
              </ListLine>
            ) : (
              <>
                {workGroups.map((group) => (
                  <PickerSection key={group.id} label={showGroupHeaders ? group.name : undefined}>
                    {group.items.map(threadRow)}
                  </PickerSection>
                ))}
                {ungrouped.length > 0 ? (
                  <PickerSection label={showGroupHeaders ? t`Chats without a Work` : undefined}>
                    {ungrouped.map(threadRow)}
                  </PickerSection>
                ) : null}
                {feed.isFetchNextPageError ? (
                  <InlineErrorRow
                    message={<Trans>More chats couldn't load.</Trans>}
                    onRetry={() => void feed.fetchNextPage()}
                  />
                ) : feed.hasNextPage ? (
                  <PickerSection>
                    <li>
                      <ListRow
                        density="menu"
                        onOpen={() => void feed.fetchNextPage()}
                        disabled={feed.isFetchingNextPage || feed.isPlaceholderData}
                        title={
                          <span className={role.secondary}>
                            {feed.isFetchingNextPage ? (
                              <Trans>Loading more…</Trans>
                            ) : (
                              <Trans>Show more</Trans>
                            )}
                          </span>
                        }
                      />
                    </li>
                  </PickerSection>
                ) : null}
              </>
            )}
          </PickerResults>
        </Picker>
      </PopoverContent>
    </Popover>
  );
}
