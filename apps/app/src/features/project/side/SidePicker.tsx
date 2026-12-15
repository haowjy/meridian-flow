import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ProjectChatItem } from "@meridian/contracts/protocol";
import { MessageSquare, Pin, Plus } from "lucide-react";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { useProjectChatFeed } from "@/client/query/useProjectChatFeed";
import { ChatFeedList } from "@/components/app/ChatFeedList";
import { useDensityPopoverCollisionProps } from "@/components/ui/density-popover-collision";
import { dropdownSurfaceVariants } from "@/components/ui/dropdown-presentation";
import { ListRow } from "@/components/ui/list-row";
import { ChooserMark } from "@/components/ui/marks";
import {
  Picker,
  PickerResults,
  PickerSearch,
  PickerSection,
  PickerSeparator,
} from "@/components/ui/picker";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { displayThreadTitle } from "@/lib/thread-title";
import { cn } from "@/lib/utils";
import { useNewDocument } from "../context/use-new-document";
import { useChatGroups } from "../shell/sidebar/use-chat-groups";
import { titleChipClass } from "../shell/tab-chip";
import { useWorkScope } from "../use-work-scope";
import { DocumentChoices } from "./DocumentChoices";
import { type PlacedItem, useMainForSide, usePlace, useSideItem } from "./SideView";
import { mainMode } from "./side-item";

export function SidePicker({
  projectId,
  name,
  icon,
  flushStart = false,
}: {
  projectId: string;
  name: string | null;
  icon: ReactNode;
  flushStart?: boolean;
}) {
  const densityPopoverCollisionProps = useDensityPopoverCollisionProps();
  const [open, setOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={name === null ? t`Open in side panel` : t`Side panel, ${name}`}
          aria-expanded={open}
          aria-haspopup="dialog"
          data-flush-start={flushStart && name ? "" : undefined}
          className={cn("focus-ring min-w-0 text-left", titleChipClass(name ? "tab" : "quiet"))}
        >
          {icon}
          <span className="min-w-0 truncate text-xs font-medium">{name ?? t`Files`}</span>
          <ChooserMark />
        </button>
      </PopoverTrigger>
      <PopoverContent
        {...densityPopoverCollisionProps}
        align="start"
        className={cn(
          dropdownSurfaceVariants({ measure: "catalog" }),
          "flex max-h-[min(32rem,70vh)]",
        )}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          searchRef.current?.focus();
        }}
      >
        {open ? (
          <SidePickerLists
            projectId={projectId}
            searchRef={searchRef}
            onDone={() => setOpen(false)}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function SidePickerLists({
  projectId,
  searchRef,
  onDone,
}: {
  projectId: string;
  searchRef: React.RefObject<HTMLInputElement | null>;
  onDone: () => void;
}) {
  const main = useMainForSide();
  const place = usePlace();
  const shown = useSideItem().item;
  const choose = useCallback(
    (item: PlacedItem) => {
      place(item);
      onDone();
    },
    [place, onDone],
  );
  const openDocumentInSide = useCallback(
    (documentId: string) => choose({ kind: "document", documentId }),
    [choose],
  );
  const sideOpener = useMemo(
    () => ({ kind: "side" as const, openInSide: openDocumentInSide }),
    [openDocumentInSide],
  );
  const onNewDocument = useNewDocument(projectId, sideOpener);
  return mainMode(main) === "chat" ? (
    <DocumentChoices
      projectId={projectId}
      current={shown?.kind === "document" ? shown.documentId : null}
      searchRef={searchRef}
      choose={openDocumentInSide}
      onNewDocument={onNewDocument}
    />
  ) : (
    <ChatChoices projectId={projectId} searchRef={searchRef} choose={choose} />
  );
}

const chatItem = (chatId: string): PlacedItem => ({ kind: "chat", chatId });

function ChatChoices({
  projectId,
  searchRef,
  choose,
}: {
  projectId: string;
  searchRef: React.RefObject<HTMLInputElement | null>;
  choose: (item: PlacedItem) => void;
}) {
  const [query, setQuery] = useState("");
  const shown = useSideItem().item;
  const { workId, noWorkId } = useWorkScope(projectId);
  const { scopedFeed, othersFeed, groups, pinnedIds } = useChatGroups(projectId, workId, noWorkId);
  const search = query.trim();
  const searchFeed = useProjectChatFeed(projectId, {
    search: search || null,
    enabled: Boolean(search),
  });
  const found = search ? searchFeed.items : [];
  const row = (chat: ProjectChatItem) => {
    const Icon = pinnedIds.has(chat.id) || chat.isFavorite ? Pin : MessageSquare;
    return (
      <li key={chat.id}>
        <ListRow
          density="menu"
          current={shown?.kind === "chat" && shown.chatId === chat.id}
          onOpen={() => choose(chatItem(chat.id))}
          leading={<Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
          title={displayThreadTitle(chat.title)}
        />
      </li>
    );
  };
  return (
    <Picker label={t`Beside`} busy={search ? searchFeed.isFetching : undefined}>
      <PickerSearch
        ref={searchRef}
        value={query}
        onChange={setQuery}
        onSubmit={() => {
          const first = found[0];
          if (first) choose(chatItem(first.id));
        }}
        label={t`Find a chat`}
      />
      <PickerResults bound="fill" stale={Boolean(search) && searchFeed.isPlaceholderData}>
        {search ? (
          <ChatFeedList
            feed={searchFeed}
            density="menu"
            iconSlot
            mode="picker-section"
            label={t`Results`}
            isEmpty={found.length === 0}
            empty={<Trans>No chats match “{search}”.</Trans>}
          >
            {found.map(row)}
          </ChatFeedList>
        ) : (
          <>
            <ChatFeedList
              feed={scopedFeed}
              density="menu"
              iconSlot
              mode="picker-section"
              isEmpty={groups.pinned.length + groups.scoped.length === 0}
            >
              {groups.pinned.map(row)}
              {groups.scoped.map(row)}
            </ChatFeedList>
            {groups.othersPinned.length + groups.others.length > 0 ? (
              <ChatFeedList
                feed={othersFeed}
                density="menu"
                iconSlot
                mode="picker-section"
                label={t`Other chats`}
                isEmpty={false}
              >
                {groups.othersPinned.map(row)}
                {groups.others.map(row)}
              </ChatFeedList>
            ) : null}
          </>
        )}
      </PickerResults>
      <div className="shrink-0">
        <PickerSeparator />
        <PickerSection>
          <li>
            <ListRow
              density="menu"
              leading={<Plus aria-hidden className="text-muted-foreground" />}
              onOpen={() => choose({ kind: "chat", chatId: null })}
              title={<Trans>New chat</Trans>}
            />
          </li>
        </PickerSection>
      </div>
    </Picker>
  );
}
