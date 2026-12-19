import { t } from "@lingui/core/macro";
import { entryTitle } from "@meridian/contracts/protocol";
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
import type { NewDocumentSideMeta } from "../context/use-new-document";
import { BandIconButton } from "../shell/BandIconButton";
import { PaneHeader } from "../shell/PaneHeader";
import { PanelToggleSpacer } from "../shell/PanelToggleButton";
import { DocumentPanePicker, SidePicker } from "./SidePicker";
import { useSideItem } from "./SideView";
import type { SideFailure } from "./side-item";

export function useSideChatName(projectId: string, chatId: string | null): string {
  const title = useChatTitle(projectId, chatId);
  if (chatId === null) return t`New chat`;
  return title;
}

function SideBand({
  picker,
  failed,
  leading,
  actions,
  onOpenInMain,
  reservePanelToggle = true,
}: {
  picker: ReactNode;
  failed: SideFailure | null;
  leading?: ReactNode;
  actions?: ReactNode;
  onOpenInMain?: () => void;
  reservePanelToggle?: boolean;
}) {
  const [dismissed, setDismissed] = useState<SideFailure | null>(null);
  const shownFailure = failed !== dismissed ? failed : null;
  return (
    <PaneHeader
      className={!leading ? "pl-2" : undefined}
      leading={leading}
      title={picker}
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
        shownFailure ? (
          <InlineErrorRow
            message={t`Couldn't look up the document to show here.`}
            onRetry={shownFailure.retry}
            onDismiss={() => setDismissed(shownFailure)}
          />
        ) : null
      }
    />
  );
}

export function SideDocumentHeader({
  projectId,
  document,
  failed = null,
  onOpenDocument,
  onOpenInMain,
  openTabs,
  actions,
  reservePanelToggle,
}: {
  projectId: string;
  document: OpenDocument;
  failed?: SideFailure | null;
  onOpenDocument: (documentId: string, meta?: NewDocumentSideMeta) => void;
  onOpenInMain?: () => void;
  openTabs?: Lane<"document">["tabs"];
  actions?: ReactNode;
  reservePanelToggle?: boolean;
}) {
  const accountId = useAccountId();
  const Icon = fileKindIcon(document);
  return (
    <SideBand
      failed={failed}
      leading={
        <BandIconButton
          label={t`Browse files`}
          onClick={() => navigateBrowse(accountId, projectId, null)}
        >
          <Home aria-hidden />
        </BandIconButton>
      }
      picker={
        <DocumentPanePicker
          projectId={projectId}
          name={entryTitle(document)}
          icon={<Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
          current={document.documentId}
          openTabs={openTabs}
          onPick={onOpenDocument}
        />
      }
      actions={actions}
      onOpenInMain={onOpenInMain}
      reservePanelToggle={reservePanelToggle}
    />
  );
}

export function SideTrashedDocumentHeader({
  projectId,
  documentId,
  failed = null,
  onOpenDocument,
  onOpenInMain,
  openTabs,
  actions,
  reservePanelToggle,
}: {
  projectId: string;
  documentId: string;
  failed?: SideFailure | null;
  onOpenDocument: (documentId: string, meta?: NewDocumentSideMeta) => void;
  onOpenInMain?: () => void;
  openTabs?: Lane<"document">["tabs"];
  actions?: ReactNode;
  reservePanelToggle?: boolean;
}) {
  const accountId = useAccountId();
  const standing = useDocumentStanding(projectId, documentId);
  const name = standing.kind === "in-trash" ? entryTitle(standing.node) : t`Trash`;
  return (
    <SideBand
      failed={failed}
      leading={
        <BandIconButton
          label={t`Browse files`}
          onClick={() => navigateBrowse(accountId, projectId, null)}
        >
          <Home aria-hidden />
        </BandIconButton>
      }
      picker={
        <DocumentPanePicker
          projectId={projectId}
          name={name}
          icon={<Trash2 aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
          current={documentId}
          openTabs={openTabs}
          onPick={onOpenDocument}
        />
      }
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
  const side = useSideItem();
  const activity = useThreadActivity({ threadId: threadId ?? "", seed: null });
  const name = useSideChatName(projectId, threadId);
  const chatState = useChatState(projectId, threadId);
  return (
    <SideBand
      failed={side.failed}
      picker={
        <SidePicker
          projectId={projectId}
          name={name}
          icon={<ChatTabIcon state={chatState.state} reason={chatState.reason} />}
          flushStart
        />
      }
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
  pending = false,
  title,
  browseActive = true,
  onBrowse,
  onOpenInMain,
  actions,
  reservePanelToggle = true,
}: {
  projectId: string;
  pending?: boolean;
  title?: ReactNode;
  browseActive?: boolean;
  onBrowse?: () => void;
  onOpenInMain?: () => void;
  actions?: ReactNode;
  reservePanelToggle?: boolean;
}) {
  const accountId = useAccountId();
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
        pending ? (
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
