import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { DraftId } from "@meridian/contracts";
import type { Work } from "@meridian/contracts/protocol";
import type { PendingInboxItem } from "@meridian/contracts/threads";
import { Clock, GitFork, Plug } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSettingsNavigation } from "@/features/account/SettingsDialog";
import { AnchoredCards } from "./ChatCards";
import { ChatColumn } from "./ChatColumn";
import { ChatComposerToolbar } from "./ChatComposerToolbar";
import { DraftDock } from "./DraftDock";
import { MessageActivityRow } from "./subagent/DeliveryEventRows";
import { TranscriptNotice } from "./TranscriptNotice";
import { useDraftDock } from "./useDraftDock";

function namedClient(clientLabel: string): string | null {
  return clientLabel.trim().length > 0 && clientLabel !== "Connected app" ? clientLabel : null;
}

function itemSender(item: PendingInboxItem) {
  const { provenance } = item;
  if (provenance.kind === "agent") return provenance.sender;
  if (provenance.kind === "child") return { ref: provenance.handle, title: provenance.agentName };
  return null;
}

export function ConnectedAppWaitingMessages({
  clientLabel,
  items,
}: {
  clientLabel: string;
  items: readonly PendingInboxItem[];
}) {
  const client = namedClient(clientLabel);
  return (
    <section
      aria-label={t`Messages waiting for the connected app`}
      data-connected-app-waiting=""
      className="flex flex-col gap-[var(--chat-space-inline)] py-[var(--chat-space-block)] opacity-80"
    >
      {items.map((item) => (
        <MessageActivityRow key={item.id} sender={itemSender(item)} message={item.summary} />
      ))}
      <TranscriptNotice
        className="min-h-0 py-0"
        mark={<Clock aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
        label={
          client ? (
            <Trans>Waiting for {client} to check in</Trans>
          ) : (
            <Trans>Waiting for your connected app to check in</Trans>
          )
        }
      />
    </section>
  );
}

export function ConnectedAppChatHeader({
  clientLabel,
  agentName,
}: {
  clientLabel: string;
  agentName: string | null;
}) {
  const { open: openSettings } = useSettingsNavigation();
  const client = namedClient(clientLabel);
  return (
    <div className="shrink-0 border-b border-border-subtle bg-paper" data-connected-app-header="">
      <ChatColumn>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Plug className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              {client ?? <Trans>Connected app</Trans>}
            </span>
            {agentName ? (
              <span data-connected-app-agent="">
                {client ? (
                  <Trans>
                    <span className="font-medium text-foreground">{agentName}</span> runs on{" "}
                    {client}’s own model. Changes land here.
                  </Trans>
                ) : (
                  <Trans>
                    <span className="font-medium text-foreground">{agentName}</span> runs on your
                    connected app’s own model. Changes land here.
                  </Trans>
                )}
              </span>
            ) : (
              <span>
                {client ? (
                  <Trans>Changes from {client} land here.</Trans>
                ) : (
                  <Trans>Changes from your connected app land here.</Trans>
                )}
              </span>
            )}
          </div>
          <button
            type="button"
            className="text-button shrink-0 text-xs"
            onClick={() => openSettings("connected-apps")}
          >
            <Trans>Manage</Trans>
          </button>
        </div>
      </ChatColumn>
    </div>
  );
}

export function ConnectedAppChatFooter({
  threadId,
  projectId,
  active,
  activeWork,
  generating,
  runningTurn,
  composerStrip,
  hasComposerCards,
  canFork,
  onFork,
}: {
  threadId: string;
  projectId: string;
  active: boolean;
  activeWork: Work | null;
  generating: boolean;
  runningTurn?: { draftId?: DraftId | null } | null;
  composerStrip?: ReactNode;
  hasComposerCards: boolean;
  canFork: boolean;
  onFork: () => void;
}) {
  const dock = useDraftDock({ threadId, generating, active });

  return (
    <div data-command-surface data-connected-app-footer={threadId}>
      {hasComposerCards ? (
        <div className="mb-2">
          <AnchoredCards anchor="composer" />
        </div>
      ) : null}
      <div>
        {composerStrip ? (
          <div className="mx-[var(--chat-space-block)] rounded-t-xl border border-b-0 border-border bg-card">
            {composerStrip}
          </div>
        ) : null}
        <DraftDock dock={dock} />
        <div className="flex flex-wrap items-center justify-between gap-[var(--chat-space-inline)] rounded-xl border border-border bg-card px-[var(--chat-card-pad-x)] py-[var(--chat-card-pad-y)]">
          <div className="min-w-0 flex-1">
            {activeWork ? (
              <ChatComposerToolbar
                projectId={projectId}
                threadId={threadId}
                work={activeWork}
                agent={null}
                runningTurn={runningTurn}
              />
            ) : null}
          </div>
          <div className="shrink-0">
            {canFork ? (
              <Button type="button" size="sm" onClick={onFork}>
                <GitFork className="size-3.5" aria-hidden />
                <Trans>Continue in chat</Trans>
              </Button>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">
                    <Button type="button" size="sm" disabled>
                      <GitFork className="size-3.5" aria-hidden />
                      <Trans>Continue in chat</Trans>
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top">
                  <Trans>No edits to continue from yet</Trans>
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
