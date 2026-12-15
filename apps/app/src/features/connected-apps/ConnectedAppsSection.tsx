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
import { i18n } from "@/lib/i18n";
import { formatRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

type SetupClient = "claude-code" | "codex" | "claude" | "other";
type SetupMode = "prompt" | "manual";

const SETUP_CLIENTS: ReadonlyArray<{ id: SetupClient; label: string }> = [
  { id: "claude-code", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "claude", label: "Claude" },
  { id: "other", label: "Other" },
];

function formatConnectedDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(i18n.locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function setupContent(
  client: SetupClient,
  mode: SetupMode,
  mcpUrl: string,
): { text: string; note?: string } {
  if (mode === "prompt") {
    switch (client) {
      case "claude-code":
        return {
          text: `Add Meridian Flow as a remote MCP server at ${mcpUrl} named meridian-flow (HTTP transport), then start sign-in so I can approve it in my browser.`,
        };
      case "codex":
        return {
          text: `Add Meridian Flow as an MCP server at ${mcpUrl} named meridian-flow, then start sign-in so I can approve it in my browser.`,
        };
      case "claude":
        return {
          text: `Add a custom connector in Claude Settings → Connectors using ${mcpUrl}, then sign in to approve access.`,
        };
      case "other":
        return {
          text: `Connect to the remote MCP server at ${mcpUrl} using OAuth sign-in.`,
        };
    }
  }

  switch (client) {
    case "claude-code":
      return { text: `claude mcp add --transport http meridian-flow ${mcpUrl}` };
    case "codex":
      return { text: `codex mcp add meridian-flow --url ${mcpUrl}` };
    case "claude":
      return {
        text: mcpUrl,
        note: t`Paste into Settings → Connectors → Add custom connector.`,
      };
    case "other":
      return {
        text: mcpUrl,
        note: t`Streamable HTTP MCP endpoint with OAuth.`,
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
          <Trans>Apps on your computer that can read and edit your Spaces.</Trans>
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

      <ConnectAppPanel />
    </div>
  );
}

function ConnectAppPanel() {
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
  const content = setupContent(client, mode, mcpUrl);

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
        <div
          role="tablist"
          aria-label={t`App client`}
          className="flex flex-wrap items-center gap-1"
        >
          {SETUP_CLIENTS.map((item) => {
            const active = client === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleSelectClient(item.id)}
                className={cn(
                  "focus-ring rounded-md px-2.5 py-1 text-xs transition-colors",
                  active
                    ? "bg-ink-fill-strong font-medium text-foreground"
                    : "text-muted-foreground hover:bg-ink-fill hover:text-foreground",
                )}
              >
                {item.id === "other" ? <Trans>Other</Trans> : item.label}
              </button>
            );
          })}
        </div>

        <div
          role="tablist"
          aria-label={t`Setup method`}
          className="inline-flex items-center rounded-md bg-ink-fill p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "prompt"}
            onClick={() => handleSelectMode("prompt")}
            className={cn(
              "focus-ring rounded px-2 py-1 text-xs transition-colors",
              mode === "prompt"
                ? "bg-card font-medium text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Trans>Prompt</Trans>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "manual"}
            onClick={() => handleSelectMode("manual")}
            className={cn(
              "focus-ring rounded px-2 py-1 text-xs transition-colors",
              mode === "manual"
                ? "bg-card font-medium text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Trans>Manual</Trans>
          </button>
        </div>
      </div>

      <div className="mt-3 rounded-lg border border-border bg-card p-3">
        <div className="flex items-start justify-between gap-3">
          {mode === "manual" ? (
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
      </div>
    </section>
  );
}
