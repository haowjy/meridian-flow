import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ConnectedAppView } from "@meridian/contracts/mcp";
import { Check, Copy, Laptop } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useConnectedApps, useDisconnectConnectedApp } from "@/client/query/useConnectedApps";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { role } from "@/components/ui/roles";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { i18n } from "@/lib/i18n";
import { formatRelativeTime } from "@/lib/relative-time";

type SetupClient = "claude-code" | "codex" | "claude" | "other";
type SetupMode = "prompt" | "manual";

const SETUP_CLIENTS: ReadonlyArray<{ id: SetupClient; label: string }> = [
  { id: "claude-code", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "claude", label: "Claude" },
  { id: "other", label: "Other" },
];

function matchSetupClient(app: ConnectedAppView): SetupClient {
  const label = app.clientLabel.trim().toLowerCase();
  if (label === "claude code") return "claude-code";
  if (label === "codex") return "codex";
  if (label === "claude") return "claude";
  return "other";
}

function formatConnectedDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(i18n.locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

const PLUGIN_INSTALL_GUIDE_URL =
  "https://github.com/haowjy/meridian-flow-plugin/blob/main/INSTALL.md";

function setupContent(
  client: SetupClient,
  mode: SetupMode,
  mcpUrl: string,
): { text: string; note?: string } {
  if (mode === "prompt") {
    switch (client) {
      case "claude-code":
        return {
          text: `Set up Meridian Flow in this coding agent using the guide at ${PLUGIN_INSTALL_GUIDE_URL}. Install the Meridian Flow plugin, then start the Meridian Flow MCP sign-in so I can approve it in my browser.`,
          note: t`Paste this into Claude Code to install the plugin and sign in.`,
        };
      case "codex":
        return {
          text: `Set up Meridian Flow in this coding agent using the guide at ${PLUGIN_INSTALL_GUIDE_URL}. Add the Meridian Flow MCP server, then start the Meridian Flow MCP sign-in so I can approve it in my browser.`,
          note: t`Paste this into Codex to connect Meridian Flow and sign in.`,
        };
      case "claude":
      case "other":
        break;
    }
  }

  switch (client) {
    case "claude-code":
      return {
        text: `claude mcp add --transport http meridian-flow ${mcpUrl}`,
        note: t`Run in your terminal, then run /mcp in Claude Code to sign in.`,
      };
    case "codex":
      return {
        text: `codex mcp add meridian-flow --url ${mcpUrl} && codex mcp login meridian-flow`,
        note: t`Run in your terminal and approve access in the browser window that opens.`,
      };
    case "claude":
      return {
        text: mcpUrl,
        note: t`Paste into Claude Settings → Connectors → Add custom connector.`,
      };
    case "other":
      return {
        text: mcpUrl,
        note: t`Streamable HTTP MCP endpoint with OAuth sign-in.`,
      };
  }
}

export function ConnectedAppsSection() {
  const list = useConnectedApps();
  const disconnect = useDisconnectConnectedApp();
  const [disconnectFailedId, setDisconnectFailedId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const apps = list.data ?? [];

  const handleDisconnect = (app: ConnectedAppView) => {
    setDisconnectFailedId(null);
    disconnect.mutate(app.id, {
      onError: () => {
        setDisconnectFailedId(app.id);
      },
    });
  };

  return (
    <div>
      <header className="mb-5">
        <h2 className={role.sectionHeading}>
          <Trans>Connected apps</Trans>
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Apps that can read and edit your Spaces.</Trans>
        </p>
      </header>

      <section aria-label={t`Active connected apps`}>
        {list.isError && !list.data ? (
          <InlineErrorRow
            message={t`Couldn't load connected apps.`}
            onRetry={() => void list.refetch()}
            className="px-0"
          />
        ) : list.isPending ? (
          <p className={role.emptyLine}>
            <Trans>Loading connected apps…</Trans>
          </p>
        ) : apps.length === 0 ? (
          <p className={role.emptyLine}>
            <Trans>No apps connected yet.</Trans>
          </p>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {apps.map((app) => {
              const lastUsed = formatRelativeTime(app.lastUsedAt, now);
              const connectedDate = formatConnectedDate(app.connectedAt);
              const isFailed = disconnectFailedId === app.id;
              return (
                <li key={app.id} className="py-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Laptop className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-foreground">
                          {app.clientLabel}
                        </div>
                        <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                          <span>
                            <Trans>Last used {lastUsed}</Trans>
                          </span>
                          {connectedDate ? (
                            <span>
                              <Trans>Connected {connectedDate}</Trans>
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={disconnect.isPending && disconnect.variables === app.id}
                      onClick={() => handleDisconnect(app)}
                    >
                      <Trans>Disconnect</Trans>
                    </Button>
                  </div>
                  {isFailed ? (
                    <InlineErrorRow
                      message={t`Couldn't disconnect this app.`}
                      onRetry={() => handleDisconnect(app)}
                      className="mt-2 px-0"
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <ConnectAppPanel apps={apps} now={now} />
    </div>
  );
}

function ConnectAppPanel({ apps, now }: { apps: readonly ConnectedAppView[]; now: number }) {
  const [client, setClient] = useState<SetupClient>("claude-code");
  const [mode, setMode] = useState<SetupMode>("prompt");
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    };
  }, []);

  const mcpUrl = typeof window !== "undefined" ? `${window.location.origin}/mcp` : "/mcp";
  const supportsPrompt = client === "claude-code" || client === "codex";
  const effectiveMode: SetupMode = supportsPrompt ? mode : "manual";
  const content = setupContent(client, effectiveMode, mcpUrl);
  const connectedByClient = new Map<SetupClient, ConnectedAppView>();
  for (const app of apps) {
    const bucket = matchSetupClient(app);
    if (!connectedByClient.has(bucket)) connectedByClient.set(bucket, app);
  }
  const matchedApp = connectedByClient.get(client) ?? null;

  const handleSelectClient = (next: SetupClient) => {
    setClient(next);
    setCopied(false);
  };

  const handleSelectMode = (next: SetupMode) => {
    setMode(next);
    setCopied(false);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content.text);
      setCopied(true);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      notifyFailure({
        key: "connected-apps:copy",
        title: t`Couldn't copy`,
        brief: true,
        detail: error,
      });
    }
  };

  return (
    <section className="mt-6 border-t border-border-subtle pt-5" aria-label={t`Connect an app`}>
      <h3 className={role.groupLabel}>
        <Trans>Connect an app</Trans>
      </h3>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <SegmentedTabs
          label={t`App client`}
          value={client}
          onChange={handleSelectClient}
          options={SETUP_CLIENTS.map((item) => {
            const isConnected = connectedByClient.has(item.id);
            const label = item.id === "other" ? t`Other` : item.label;
            return {
              value: item.id,
              label: (
                <span className="inline-flex items-center gap-1.5">
                  {isConnected ? (
                    <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden />
                  ) : null}
                  <span>{label}</span>
                </span>
              ),
            };
          })}
        />
        {supportsPrompt ? (
          <SegmentedTabs
            label={t`Setup method`}
            value={mode}
            onChange={handleSelectMode}
            options={[
              { value: "prompt", label: t`Prompt` },
              { value: "manual", label: t`Manual` },
            ]}
          />
        ) : null}
      </div>

      <div className="mt-3 rounded-lg border border-border bg-card p-3">
        <div className="flex items-start justify-between gap-3">
          {effectiveMode === "manual" ? (
            <code className="min-w-0 flex-1 break-all font-mono text-xs leading-relaxed text-foreground">
              {content.text}
            </code>
          ) : (
            <p className="min-w-0 flex-1 text-sm leading-relaxed text-foreground">{content.text}</p>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => void handleCopy()}
          >
            {copied ? (
              <Check className="size-3.5" aria-hidden />
            ) : (
              <Copy className="size-3.5" aria-hidden />
            )}
            {copied ? <Trans>Copied</Trans> : <Trans>Copy</Trans>}
          </Button>
        </div>
        {content.note ? <p className="mt-2 text-xs text-muted-foreground">{content.note}</p> : null}
        <div className="mt-3 flex items-center gap-1.5 border-t border-border-subtle pt-2.5 text-xs text-muted-foreground">
          <span
            className={
              matchedApp
                ? "size-1.5 shrink-0 rounded-full bg-primary"
                : "size-1.5 shrink-0 rounded-full bg-muted-foreground/40"
            }
            aria-hidden
          />
          {matchedApp ? (
            <span>
              <Trans>Connected · Last used {formatRelativeTime(matchedApp.lastUsedAt, now)}</Trans>
            </span>
          ) : (
            <span>
              <Trans>Not connected yet</Trans>
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
