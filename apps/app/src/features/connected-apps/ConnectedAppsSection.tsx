import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ConnectedAppView } from "@meridian/contracts/mcp";
import {
  Braces,
  Check,
  Code2,
  Copy,
  Laptop,
  MousePointer2,
  Sparkles,
  Terminal,
  TerminalSquare,
  Wind,
} from "lucide-react";
import { type ComponentType, type ReactNode, useEffect, useRef, useState } from "react";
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

const PLUGIN_INSTALL_GUIDE_URL =
  "https://github.com/haowjy/meridian-flow-plugin/blob/main/INSTALL.md";

const CLAUDE_CODE_PLUGIN_COMMANDS = [
  "/plugin marketplace add haowjy/meridian-flow-plugin",
  "/plugin install meridian-flow@meridian-flow-plugin",
].join("\n");

interface AppBadgeStyle {
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  className: string;
}

const KNOWN_APP_BADGES: Readonly<Record<string, AppBadgeStyle>> = {
  "claude code": {
    icon: Terminal,
    className: "border-note-border bg-warning-tint text-cinnabar",
  },
  codex: {
    icon: Code2,
    className: "border-primary/25 bg-primary/10 text-jade-text",
  },
  claude: {
    icon: Sparkles,
    className: "border-note-border bg-note-chip text-warning-ink",
  },
  cursor: {
    icon: MousePointer2,
    className: "border-inline-comment-border bg-inline-comment-bg text-inline-comment-ink",
  },
  opencode: {
    icon: TerminalSquare,
    className: "border-border bg-ink-fill text-foreground",
  },
  windsurf: {
    icon: Wind,
    className: "border-primary/25 bg-primary/10 text-syntax-builtin",
  },
  "vs code": {
    icon: Braces,
    className: "border-inline-comment-border bg-inline-comment-bg text-syntax-builtin",
  },
};

const DEFAULT_APP_BADGE: AppBadgeStyle = {
  icon: Laptop,
  className: "border-border-subtle bg-ink-fill text-muted-foreground",
};

function ConnectedAppBadge({ clientLabel }: { clientLabel: string }) {
  const key = clientLabel.trim().toLowerCase();
  const badge = KNOWN_APP_BADGES[key] ?? DEFAULT_APP_BADGE;
  const Icon = badge.icon;
  return (
    <span
      className={`inline-flex size-8 shrink-0 items-center justify-center rounded-lg border ${badge.className}`}
      aria-hidden
    >
      <Icon className="size-4" aria-hidden />
    </span>
  );
}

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

function CopyableBlock({ text, kind }: { text: string; kind: "code" | "prompt" }) {
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const copyTimer = useRef<number | null>(null);
  const copied = copiedText === text;

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    };
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(text);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedText(null), 2000);
    } catch (error) {
      notifyFailure({
        key: "connected-apps:copy",
        title: t`Couldn't copy`,
        brief: true,
        detail: error,
      });
    }
  };

  if (kind === "code") {
    return (
      <div className="flex items-start justify-between gap-3 rounded-md border border-border-subtle bg-ink-fill px-3 py-2.5">
        <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground">
          <code>{text}</code>
        </pre>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="shrink-0 bg-card"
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
    );
  }

  return (
    <div className="flex items-start justify-between gap-3">
      <p className="min-w-0 flex-1 text-sm leading-relaxed text-foreground">{text}</p>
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
  );
}

function renderSetupBody(client: SetupClient, mode: SetupMode, mcpUrl: string): ReactNode {
  if (mode === "prompt") {
    if (client === "claude-code") {
      return (
        <>
          <CopyableBlock
            kind="prompt"
            text={`Set up Meridian Flow in this coding agent using the guide at ${PLUGIN_INSTALL_GUIDE_URL}. Install the Meridian Flow plugin, then start the Meridian Flow MCP sign-in so I can approve it in my browser.`}
          />
          <p className="mt-2 text-xs text-muted-foreground">
            <Trans>Paste this into Claude Code to install the plugin and sign in.</Trans>
          </p>
        </>
      );
    }
    if (client === "codex") {
      return (
        <>
          <CopyableBlock
            kind="prompt"
            text={`Set up Meridian Flow in this coding agent using the guide at ${PLUGIN_INSTALL_GUIDE_URL}. Add the Meridian Flow MCP server, then start the Meridian Flow MCP sign-in so I can approve it in my browser.`}
          />
          <p className="mt-2 text-xs text-muted-foreground">
            <Trans>Paste this into Codex to connect Meridian Flow and sign in.</Trans>
          </p>
        </>
      );
    }
  }

  switch (client) {
    case "claude-code":
      return (
        <div className="space-y-3.5">
          <div>
            <p className="mb-1.5 text-xs font-medium text-foreground">
              <Trans>Install the Meridian Flow plugin in Claude Code (recommended)</Trans>
            </p>
            <CopyableBlock kind="code" text={CLAUDE_CODE_PLUGIN_COMMANDS} />
          </div>
          <div>
            <p className="mb-1.5 text-xs font-medium text-muted-foreground">
              <Trans>Or add only the MCP server, from your terminal</Trans>
            </p>
            <CopyableBlock
              kind="code"
              text={`claude mcp add --transport http meridian-flow ${mcpUrl}`}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            <Trans>
              Run <code className="font-mono text-foreground">/mcp</code> in Claude Code and approve
              access in your browser. No API key to copy.
            </Trans>
          </p>
        </div>
      );
    case "codex":
      return (
        <div className="space-y-2.5">
          <CopyableBlock
            kind="code"
            text={[
              `codex mcp add meridian-flow --url ${mcpUrl}`,
              "codex mcp login meridian-flow",
            ].join("\n")}
          />
          <p className="text-xs text-muted-foreground">
            <Trans>
              Run in your terminal and approve access in the browser window that opens. No API key
              to copy.
            </Trans>
          </p>
        </div>
      );
    case "claude":
      return (
        <div className="space-y-2">
          <CopyableBlock kind="code" text={mcpUrl} />
          <p className="text-xs text-muted-foreground">
            <Trans>Paste into Claude Settings → Connectors → Add custom connector.</Trans>
          </p>
        </div>
      );
    case "other":
      return (
        <div className="space-y-2">
          <CopyableBlock kind="code" text={mcpUrl} />
          <p className="text-xs text-muted-foreground">
            <Trans>Streamable HTTP MCP endpoint with OAuth sign-in.</Trans>
          </p>
        </div>
      );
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
                    <div className="flex min-w-0 items-center gap-3">
                      <ConnectedAppBadge clientLabel={app.clientLabel} />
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

  const mcpUrl = typeof window !== "undefined" ? `${window.location.origin}/mcp` : "/mcp";
  const supportsPrompt = client === "claude-code" || client === "codex";
  const effectiveMode: SetupMode = supportsPrompt ? mode : "manual";
  const connectedByClient = new Map<SetupClient, ConnectedAppView>();
  for (const app of apps) {
    const bucket = matchSetupClient(app);
    if (!connectedByClient.has(bucket)) connectedByClient.set(bucket, app);
  }
  const matchedApp = connectedByClient.get(client) ?? null;

  return (
    <section className="mt-6 border-t border-border-subtle pt-5" aria-label={t`Connect an app`}>
      <h3 className={role.groupLabel}>
        <Trans>Connect an app</Trans>
      </h3>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <SegmentedTabs
          label={t`App client`}
          value={client}
          onChange={setClient}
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
            onChange={setMode}
            options={[
              { value: "prompt", label: t`Prompt` },
              { value: "manual", label: t`Manual` },
            ]}
          />
        ) : null}
      </div>

      <div className="mt-3 rounded-lg border border-border bg-card p-3.5">
        {renderSetupBody(client, effectiveMode, mcpUrl)}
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
