import { t } from "@lingui/core/macro";
import { ArrowLeftRight, Home, Trash2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import type { Lane } from "@/client/project-shell/main-tabs";
import { navigateBrowse } from "@/client/project-shell/store";
import { useChatState } from "@/client/query/chat-state";
import type { OpenDocument } from "@/client/stores";
import { ChatTabIcon } from "@/components/app/ChatStateMark";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { IconButton } from "@/components/ui/icon-button";
import { ChatFilesMenu } from "@/features/chat/ChatFilesMenu";
import { useChatTitle } from "@/features/chat/ChatThreadTitle";
import { SubagentHeader } from "@/features/chat/SubagentHeader";
import { useThreadActivity } from "@/features/chat/useThreadActivity";
import { fileKindIcon } from "../context/context-file-icon";
import { useDocumentStanding } from "../context/use-document-standing";
import { BandIconButton } from "../shell/BandIconButton";
import { PaneHeader } from "../shell/PaneHeader";
import { PanelToggleSpacer } from "../shell/PanelToggleButton";
import { SidePicker } from "./SidePicker";
import { useSideItem } from "./SideView";
import type { SideFailure } from "./side-item";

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
  openTabs,
  reservePanelToggle = true,
}: {
  projectId: string;
  name: string | null;
  icon: ReactNode;
  leading?: ReactNode;
  actions?: ReactNode;
  onOpenInMain?: () => void;
  openTabs?: Lane<"document">["tabs"];
  reservePanelToggle?: boolean;
}) {
  const side = useSideItem();
  const [dismissed, setDismissed] = useState<SideFailure | null>(null);
  const failed = side.failed !== dismissed ? side.failed : null;
  const flushStart = !leading;
  return (
    <PaneHeader
      className={flushStart ? "pl-2" : undefined}
      leading={leading}
      title={
        <SidePicker
          projectId={projectId}
          name={name}
          icon={icon}
          flushStart={flushStart}
          openTabs={openTabs}
        />
      }
      actions={
        <div className="flex items-center gap-0.5">
          {actions}
          {onOpenInMain ? (
            <IconButton size="sm" label={t`Swap with main`} onClick={onOpenInMain}>
              <ArrowLeftRight aria-hidden />
            </IconButton>
          ) : null}
          {reservePanelToggle ? <PanelToggleSpacer /> : null}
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
  openTabs,
  actions,
  reservePanelToggle,
}: {
  projectId: string;
  document: OpenDocument;
  onOpenInMain?: () => void;
  openTabs?: Lane<"document">["tabs"];
  actions?: ReactNode;
  reservePanelToggle?: boolean;
}) {
  const accountId = useAccountId();
  const Icon = fileKindIcon(document.name);
  return (
    <SideBand
      projectId={projectId}
      name={document.name}
      icon={<Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
      leading={
        <BandIconButton
          label={t`Browse files`}
          onClick={() => navigateBrowse(accountId, projectId, null)}
        >
          <Home aria-hidden />
        </BandIconButton>
      }
      openTabs={openTabs}
      actions={actions}
      onOpenInMain={onOpenInMain}
      reservePanelToggle={reservePanelToggle}
    />
  );
}

export function SideTrashedDocumentHeader({
  projectId,
  documentId,
  onOpenInMain,
  openTabs,
  actions,
  reservePanelToggle,
}: {
  projectId: string;
  documentId: string;
  onOpenInMain?: () => void;
  openTabs?: Lane<"document">["tabs"];
  actions?: ReactNode;
  reservePanelToggle?: boolean;
}) {
  const accountId = useAccountId();
  const standing = useDocumentStanding(projectId, documentId);
  const name = standing.kind === "in-trash" ? standing.node.name : t`Trash`;
  return (
    <SideBand
      projectId={projectId}
      name={name}
      icon={<Trash2 aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
      leading={
        <BandIconButton
          label={t`Browse files`}
          onClick={() => navigateBrowse(accountId, projectId, null)}
        >
          <Home aria-hidden />
        </BandIconButton>
      }
      openTabs={openTabs}
      actions={actions}
      onOpenInMain={onOpenInMain}
      reservePanelToggle={reservePanelToggle}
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
  return (
    <SideBand
      projectId={projectId}
      name={name}
      icon={<ChatTabIcon state={chatState.state} reason={chatState.reason} />}
      actions={
        threadId ? (
          <>
            <ChatFilesMenu projectId={projectId} threadId={threadId} />
            <SubagentHeader threadId={threadId} nodes={activity.activity.children} />
          </>
        ) : null
      }
      onOpenInMain={onOpenInMain}
    />
  );
}

export function SideEmptyHeader({
  projectId,
  title,
  browseActive = true,
  onBrowse,
  onOpenInMain,
  actions,
  reservePanelToggle = true,
}: {
  projectId: string;
  title?: ReactNode;
  browseActive?: boolean;
  onBrowse?: () => void;
  onOpenInMain?: () => void;
  actions?: ReactNode;
  reservePanelToggle?: boolean;
}) {
  const accountId = useAccountId();
  const side = useSideItem();
  return (
    <PaneHeader
      className="pl-2"
      leading={
        <BandIconButton
          label={t`Browse files`}
          active={browseActive}
          data-flush-start=""
          onClick={onBrowse ?? (() => navigateBrowse(accountId, projectId, null))}
        >
          <Home aria-hidden />
        </BandIconButton>
      }
      title={
        side.pending ? (
          <span className="px-2 text-xs text-muted-foreground">{t`Finding a document…`}</span>
        ) : (
          (title ?? null)
        )
      }
      actions={
        <div className="flex items-center gap-0.5">
          {actions}
          {onOpenInMain ? (
            <IconButton size="sm" label={t`Swap with main`} onClick={onOpenInMain}>
              <ArrowLeftRight aria-hidden />
            </IconButton>
          ) : null}
          {reservePanelToggle ? <PanelToggleSpacer /> : null}
        </div>
      }
    />
  );
}
