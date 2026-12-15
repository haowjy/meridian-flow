import { Trans } from "@lingui/react/macro";
import type { Work } from "@meridian/contracts/protocol";
import type { AiWriteMode } from "@meridian/contracts/works";
import { GitFork, Plug } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSettingsNavigation } from "@/features/account/SettingsDialog";
import type { ComposerAgentControlProps } from "@/features/agents/ComposerAgentControl";
import { AnchoredCards } from "./ChatCards";
import { ChatColumn } from "./ChatColumn";
import { ChatComposerToolbar } from "./ChatComposerToolbar";
import { DraftDock } from "./DraftDock";
import { useDraftDock } from "./useDraftDock";

export function McpChangeLogHeader({ clientLabel }: { clientLabel: string }) {
  const { open: openSettings } = useSettingsNavigation();
  const hasNamedClient = clientLabel.trim().length > 0 && clientLabel !== "Local";
  return (
    <div className="shrink-0 border-b border-border-subtle bg-paper" data-mcp-changelog-header="">
      <ChatColumn>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Plug className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              {hasNamedClient ? (
                <Trans>Local edits · {clientLabel}</Trans>
              ) : (
                <Trans>Local edits</Trans>
              )}
            </span>
            <span>
              {hasNamedClient ? (
                <Trans>Changes from {clientLabel} land here.</Trans>
              ) : (
                <Trans>Changes from your local tool land here.</Trans>
              )}
            </span>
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

export function McpChangeLogFooter({
  threadId,
  projectId,
  active,
  activeWork,
  agent,
  generating,
  writeMode,
  onWriteModeChange,
  composerStrip,
  hasComposerCards,
  canFork,
  onFork,
}: {
  threadId: string;
  projectId: string;
  active: boolean;
  activeWork: Work | null;
  agent: ComposerAgentControlProps | null;
  generating: boolean;
  writeMode: AiWriteMode;
  onWriteModeChange: (mode: AiWriteMode) => void;
  composerStrip?: ReactNode;
  hasComposerCards: boolean;
  canFork: boolean;
  onFork: () => void;
}) {
  const dock = useDraftDock({ threadId, generating, active });

  return (
    <div data-command-surface data-mcp-changelog-footer={threadId}>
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
                agent={agent}
                writeMode={writeMode}
                onWriteModeChange={onWriteModeChange}
              />
            ) : null}
          </div>
          <div className="shrink-0">
            {canFork ? (
              <Button type="button" size="sm" onClick={onFork}>
                <GitFork className="size-3.5" aria-hidden />
                <Trans>Fork to chat</Trans>
              </Button>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">
                    <Button type="button" size="sm" disabled>
                      <GitFork className="size-3.5" aria-hidden />
                      <Trans>Fork to chat</Trans>
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top">
                  <Trans>Nothing to fork yet</Trans>
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
