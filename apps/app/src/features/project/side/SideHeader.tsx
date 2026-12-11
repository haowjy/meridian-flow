import { t } from "@lingui/core/macro";
import { ArrowLeftRight, Home, StickyNote, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState, type WheelEvent } from "react";
import { useAccountId } from "@/client/account/account-context";
import { hideSideDocument } from "@/client/project-shell/store";
import { useChatState } from "@/client/query/chat-state";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import type { OpenDocument } from "@/client/stores";
import { ChatTabIcon } from "@/components/app/ChatStateMark";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { IconButton } from "@/components/ui/icon-button";
import { ChooserMark } from "@/components/ui/marks";
import { ChatFilesMenu } from "@/features/chat/ChatFilesMenu";
import { useChatTitle } from "@/features/chat/ChatThreadTitle";
import { SubagentHeader } from "@/features/chat/SubagentHeader";
import { useThreadActivity } from "@/features/chat/useThreadActivity";
import { useScrollEdges } from "@/hooks/use-scroll-edges";
import { cn } from "@/lib/utils";
import { fileKindIcon } from "../context/context-file-icon";
import { BandIconButton } from "../shell/BandIconButton";
import { PaneHeader } from "../shell/PaneHeader";
import { PanelToggleSpacer } from "../shell/PanelToggleButton";
import { tabChipClass } from "../shell/tab-chip";
import { SidePicker } from "./SidePicker";
import { useClearBrowseFolder, useSideItem } from "./SideView";
import type { SideFailure } from "./side-item";
import {
  focusHostChapter,
  type SideNotesContextValue,
  useOptionalSideNotes,
} from "./side-notes-context";

export function useSideChatName(projectId: string, chatId: string | null): string {
  const title = useChatTitle(projectId, chatId);
  if (chatId === null) return t`New chat`;
  return title;
}

function SideBand({
  projectId,
  name,
  icon,
  leading,
  actions,
  onOpenInMain,
}: {
  projectId: string;
  name: string | null;
  icon: ReactNode;
  leading?: ReactNode;
  actions?: ReactNode;
  onOpenInMain?: () => void;
}) {
  const side = useSideItem();
  const [dismissed, setDismissed] = useState<SideFailure | null>(null);
  const failed = side.failed !== dismissed ? side.failed : null;
  const flushStart = !leading;
  return (
    <PaneHeader
      className={flushStart ? "pl-2" : undefined}
      leading={leading}
      title={<SidePicker projectId={projectId} name={name} icon={icon} flushStart={flushStart} />}
      actions={
        <div className="flex items-center gap-0.5">
          {actions}
          {onOpenInMain ? (
            <IconButton size="sm" label={t`Swap with main`} onClick={onOpenInMain}>
              <ArrowLeftRight aria-hidden />
            </IconButton>
          ) : null}
          <PanelToggleSpacer />
        </div>
      }
      notice={
        failed ? (
          <InlineErrorRow
            message={t`Couldn't look up the document to show here.`}
            onRetry={failed.retry}
            onDismiss={() => setDismissed(failed)}
          />
        ) : null
      }
    />
  );
}

export function SideDocumentHeader({
  projectId,
  document,
  onOpenInMain,
}: {
  projectId: string;
  document: OpenDocument;
  onOpenInMain: () => void;
}) {
  const accountId = useAccountId();
  const clearBrowseFolder = useClearBrowseFolder();
  const Icon = fileKindIcon(document.name);
  return (
    <SideBand
      projectId={projectId}
      name={document.name}
      icon={<Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
      leading={
        <BandIconButton
          label={t`Browse files`}
          onClick={() => {
            clearBrowseFolder();
            hideSideDocument(accountId, projectId);
          }}
        >
          <Home aria-hidden />
        </BandIconButton>
      }
      onOpenInMain={onOpenInMain}
    />
  );
}

export function SideChatHeader({
  projectId,
  threadId,
  onOpenInMain,
}: {
  projectId: string;
  threadId: string | null;
  onOpenInMain?: () => void;
}) {
  const activity = useThreadActivity({ threadId: threadId ?? "", seed: null });
  const name = useSideChatName(projectId, threadId);
  const chatState = useChatState(projectId, threadId);
  const sideNotes = useOptionalSideNotes();
  const chatIcon = <ChatTabIcon state={chatState.state} reason={chatState.reason} />;
  const chatActions = threadId ? (
    <>
      <ChatFilesMenu projectId={projectId} threadId={threadId} />
      <SubagentHeader threadId={threadId} nodes={activity.activity.children} />
    </>
  ) : null;

  if (sideNotes && sideNotes.notes.length > 0) {
    return (
      <SideChatWithNotesBand
        projectId={projectId}
        name={name}
        chatIcon={chatIcon}
        chatActions={chatActions}
        onOpenInMain={onOpenInMain}
        sideNotes={sideNotes}
      />
    );
  }

  return (
    <SideBand
      projectId={projectId}
      name={name}
      icon={chatIcon}
      actions={chatActions}
      onOpenInMain={onOpenInMain}
    />
  );
}

function scrollStripWithWheel(event: WheelEvent<HTMLDivElement>) {
  if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  event.currentTarget.scrollLeft += event.deltaY;
}

function SideChatWithNotesBand({
  projectId,
  name,
  chatIcon,
  chatActions,
  onOpenInMain,
  sideNotes,
}: {
  projectId: string;
  name: string;
  chatIcon: ReactNode;
  chatActions: ReactNode;
  onOpenInMain?: () => void;
  sideNotes: SideNotesContextValue;
}) {
  const trees = useProjectTrees(projectId);
  const stripRef = useRef<HTMLDivElement>(null);
  const more = useScrollEdges(stripRef);
  const isChatActive = sideNotes.selectedId === null;

  useEffect(() => {
    stripRef.current
      ?.querySelector("[data-active-side-tab]")
      ?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [sideNotes.selectedId, sideNotes.notes.length]);

  const handleCloseNote = (documentId: string) => {
    const closingLast =
      sideNotes.notes.length === 1 && sideNotes.notes[0]?.documentId === documentId;
    const body = document.querySelector(`[data-side-note-body="${documentId}"]`);
    const hadFocus = Boolean(body?.contains(document.activeElement));
    const hostId = sideNotes.hostDocumentId;
    sideNotes.closeNote(documentId);
    if (closingLast && hadFocus && hostId) {
      requestAnimationFrame(() => focusHostChapter(hostId));
    }
  };

  return (
    <PaneHeader
      className="pl-2"
      title={
        <div
          role="tablist"
          aria-label={t`Side panel tabs`}
          data-side-tab-strip
          className="flex h-full min-w-0 flex-1 items-stretch"
        >
          <div
            ref={stripRef}
            onWheel={scrollStripWithWheel}
            data-more-start={more.start || undefined}
            data-more-end={more.end || undefined}
            className="-mx-1.5 flex min-w-0 flex-1 scroll-fade-x items-stretch overflow-x-auto overflow-y-hidden px-1.5 [--scroll-fade:1.5rem] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {isChatActive ? (
              <div
                data-active-side-tab
                className="flex min-w-20 max-w-36 shrink scroll-mx-6 items-stretch"
              >
                <SidePicker projectId={projectId} name={name} icon={chatIcon} flushStart />
              </div>
            ) : (
              <button
                type="button"
                role="tab"
                aria-selected={false}
                aria-label={name}
                data-side-chat-tab
                onClick={sideNotes.selectChat}
                className={cn(
                  "focus-ring flex min-w-16 max-w-32 shrink items-center gap-1 px-2 text-left",
                  tabChipClass(false),
                )}
                title={name}
              >
                {chatIcon}
                <span className="min-w-0 truncate text-xs font-medium">{name}</span>
                <ChooserMark />
              </button>
            )}
            {sideNotes.notes.map((note) => {
              const active = sideNotes.selectedId === note.documentId;
              const title = trees.find(note.documentId)?.file.name ?? note.title ?? t`Note`;
              return (
                <div
                  key={note.documentId}
                  data-active-side-tab={active ? "" : undefined}
                  data-side-note-tab={note.documentId}
                  onAuxClick={(event) => {
                    if (event.button === 1) handleCloseNote(note.documentId);
                  }}
                  className={cn(
                    "shrink scroll-mx-6 gap-1 px-2",
                    active ? "min-w-24 max-w-40" : "min-w-16 max-w-32",
                    tabChipClass(active),
                  )}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-label={title}
                    onClick={() => sideNotes.selectNote(note.documentId)}
                    className="focus-ring absolute inset-0"
                    title={title}
                  />
                  <StickyNote
                    aria-hidden
                    className="pointer-events-none size-3.5 shrink-0 text-muted-foreground"
                  />
                  <span
                    aria-hidden
                    className="pointer-events-none min-w-0 flex-1 truncate text-left text-xs font-medium"
                  >
                    {title}
                  </span>
                  <button
                    type="button"
                    aria-label={t`Close ${title}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      handleCloseNote(note.documentId);
                    }}
                    className="focus-ring relative z-10 grid size-4 shrink-0 place-items-center rounded-sm text-muted-foreground hover:bg-ink-fill hover:text-foreground"
                  >
                    <X className="size-3" aria-hidden />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      }
      actions={
        <div className="flex items-center gap-0.5">
          {isChatActive ? (
            <>
              {chatActions}
              {onOpenInMain ? (
                <IconButton size="sm" label={t`Swap with main`} onClick={onOpenInMain}>
                  <ArrowLeftRight aria-hidden />
                </IconButton>
              ) : null}
            </>
          ) : null}
          <PanelToggleSpacer />
        </div>
      }
    />
  );
}

export function SideEmptyHeader({ onOpenInMain }: { onOpenInMain: () => void }) {
  const side = useSideItem();
  const clearBrowseFolder = useClearBrowseFolder();
  return (
    <PaneHeader
      className="pl-2"
      leading={
        <BandIconButton
          label={t`Browse files`}
          active
          data-flush-start=""
          onClick={clearBrowseFolder}
        >
          <Home aria-hidden />
        </BandIconButton>
      }
      title={
        side.pending ? (
          <span className="px-2 text-xs text-muted-foreground">{t`Finding a document…`}</span>
        ) : null
      }
      actions={
        <div className="flex items-center gap-0.5">
          <IconButton size="sm" label={t`Swap with main`} onClick={onOpenInMain}>
            <ArrowLeftRight aria-hidden />
          </IconButton>
          <PanelToggleSpacer />
        </div>
      }
    />
  );
}
