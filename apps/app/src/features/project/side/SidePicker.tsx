import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ProjectChatItem } from "@meridian/contracts/protocol";
import { MessageSquare, Pin, Plus } from "lucide-react";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import type { Lane } from "@/client/project-shell/main-tabs";
import { useProjectChatFeed } from "@/client/query/useProjectChatFeed";
import { ChatFeedList } from "@/components/app/ChatFeedList";
import { useDensityPopoverCollisionProps } from "@/components/ui/density-popover-collision";
import { dropdownSurfaceVariants } from "@/components/ui/dropdown-presentation";
import { ListRow } from "@/components/ui/list-row";
import { ChooserMark } from "@/components/ui/marks";
import { MatchSnippet } from "@/components/ui/match-snippet";
import {
  focusPickerOnOpen,
  Picker,
  PickerResults,
  PickerSection,
  PickerSeparator,
  SettledPickerSearch,
} from "@/components/ui/picker";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { displayThreadTitle } from "@/lib/thread-title";
import { cn } from "@/lib/utils";
import { type NewDocumentSideMeta, useNewDocument } from "../context/use-new-document";
import { useChatGroups } from "../shell/sidebar/use-chat-groups";
import { titleChipClass } from "../shell/tab-chip";
import { useWorkScope } from "../use-work-scope";
import { DocumentChoices } from "./DocumentChoices";
import { type PlacedItem, useMainForSide, usePlace, useSideItem } from "./SideView";
import { mainMode } from "./side-item";

function PanePicker({
  name,
  icon,
  flushStart = false,
  renderContent,
}: {
  name: string | null;
  icon: ReactNode;
  flushStart?: boolean;
  renderContent: (onDone: () => void) => ReactNode;
}) {
  const densityPopoverCollisionProps = useDensityPopoverCollisionProps();
  const [open, setOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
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
        ref={contentRef}
        align="start"
        className={cn(
          dropdownSurfaceVariants({ measure: "catalog" }),
          "flex max-h-[min(32rem,70vh)]",
        )}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          focusPickerOnOpen(contentRef.current);
        }}
      >
        {open ? renderContent(() => setOpen(false)) : null}
      </PopoverContent>
    </Popover>
  );
}

export function DocumentPanePicker({
  projectId,
  name,
  icon,
  current,
  flushStart = false,
  openTabs,
  onPick,
}: {
  projectId: string;
  name: string | null;
  icon: ReactNode;
  current: string | null;
  flushStart?: boolean;
  openTabs?: Lane<"document">["tabs"];
  onPick: (documentId: string, meta?: NewDocumentSideMeta) => void;
}) {
  return (
    <PanePicker
      name={name}
      icon={icon}
      flushStart={flushStart}
      renderContent={(onDone) => (
        <DocumentPickerList
          projectId={projectId}
          current={current}
          openTabs={openTabs}
          onPick={onPick}
          onDone={onDone}
        />
      )}
    />
  );
}

function DocumentPickerList({
  projectId,
  current,
  openTabs,
  onPick,
  onDone,
}: {
  projectId: string;
  current: string | null;
  openTabs?: Lane<"document">["tabs"];
  onPick: (documentId: string, meta?: NewDocumentSideMeta) => void;
  onDone: () => void;
}) {
  const openDocument = useCallback(
    (documentId: string, meta?: NewDocumentSideMeta) => {
      onPick(documentId, meta);
      onDone();
    },
    [onPick, onDone],
  );
  const sideOpener = useMemo(
    () => ({ kind: "side" as const, openInSide: openDocument }),
    [openDocument],
  );
  const onNewDocument = useNewDocument(projectId, sideOpener);
  return (
    <DocumentChoices
      projectId={projectId}
      openTabs={openTabs}
      current={current}
      choose={openDocument}
      onNewDocument={onNewDocument}
    />
  );
}

export function SidePicker({
  projectId,
  name,
  icon,
  flushStart = false,
  openTabs,
}: {
  projectId: string;
  name: string | null;
  icon: ReactNode;
  flushStart?: boolean;
  openTabs?: Lane<"document">["tabs"];
}) {
  return (
    <PanePicker
      name={name}
      icon={icon}
      flushStart={flushStart}
      renderContent={(onDone) => (
        <SidePickerLists projectId={projectId} openTabs={openTabs} onDone={onDone} />
      )}
    />
  );
}

function SidePickerLists({
  projectId,
  openTabs,
  onDone,
}: {
  projectId: string;
  openTabs?: Lane<"document">["tabs"];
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
    (documentId: string, meta?: NewDocumentSideMeta) =>
      place({ kind: "document", documentId, ...meta }),
    [place],
  );
  return mainMode(main) === "chat" ? (
    <DocumentPickerList
      projectId={projectId}
      openTabs={openTabs}
      current={shown?.kind === "document" ? shown.documentId : null}
      onPick={openDocumentInSide}
      onDone={onDone}
    />
  ) : (
    <ChatChoices projectId={projectId} choose={choose} />
  );
}

const chatItem = (chatId: string): PlacedItem => ({ kind: "chat", chatId });

function ChatChoices({
  projectId,
  choose,
}: {
  projectId: string;
  choose: (item: PlacedItem) => void;
}) {
  const [search, setSearch] = useState<string | null>(null);
  const shown = useSideItem().item;
  const { workId, noWorkId } = useWorkScope(projectId);
  const { scopedFeed, othersFeed, groups, pinnedIds } = useChatGroups(projectId, workId, noWorkId);
  const searchFeed = useProjectChatFeed(projectId, { search, enabled: Boolean(search) });
  const found = search ? searchFeed.items : [];
  const row = (chat: ProjectChatItem) => {
    const Icon = pinnedIds.has(chat.id) || chat.isFavorite ? Pin : MessageSquare;
    return (
      <li key={chat.id}>
        <ListRow
          density="menu"
          current={shown?.kind === "chat" && shown.chatId === chat.id}
          onOpen={() => choose(chatItem(chat.id))}
          leading={
            <span className="flex h-5 shrink-0 items-center">
              <Icon className="size-4 text-muted-foreground" aria-hidden />
            </span>
          }
          title={displayThreadTitle(chat.title)}
          detail={chat.match ? <MatchSnippet {...chat.match} /> : undefined}
        />
      </li>
    );
  };
  return (
    <Picker label={t`Beside`} busy={search ? searchFeed.isFetching : undefined}>
      <SettledPickerSearch
        value={search}
        onSettle={setSearch}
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
