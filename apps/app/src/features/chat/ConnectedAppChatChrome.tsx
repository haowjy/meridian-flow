import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { PendingInboxItem } from "@meridian/contracts/threads";
import { Clock, GitFork, Plug } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSettingsNavigation } from "@/features/account/SettingsDialog";
import { ChatColumn } from "./ChatColumn";
import { MessageActivityRow } from "./subagent/DeliveryEventRows";
import { TranscriptNotice } from "./TranscriptNotice";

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

export function connectedAppPlaceholder(clientLabel: string): string {
  const client = namedClient(clientLabel);
  return client ? t`Message ${client}` : t`Message your connected app`;
}

export function ConnectedAppChatHeader({
  clientLabel,
  agentName,
  fork,
}: {
  clientLabel: string;
  agentName: string | null;
  fork: { available: boolean; onFork: () => void } | null;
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
          <div className="flex shrink-0 items-center gap-3">
            {fork ? <ContinueInChat {...fork} /> : null}
            <button
              type="button"
              className="text-button text-xs"
              onClick={() => openSettings("connected-apps")}
            >
              <Trans>Manage</Trans>
            </button>
          </div>
        </div>
      </ChatColumn>
    </div>
  );
}

function ContinueInChat({ available, onFork }: { available: boolean; onFork: () => void }) {
  const button = (
    <button
      type="button"
      className="text-button inline-flex items-center gap-1 text-xs"
      disabled={!available}
      onClick={onFork}
    >
      <GitFork className="size-3.5" aria-hidden />
      <Trans>Continue in chat</Trans>
    </button>
  );
  if (available) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">{button}</span>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <Trans>No edits to continue from yet</Trans>
      </TooltipContent>
    </Tooltip>
  );
}
