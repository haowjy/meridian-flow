import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ConnectedAppView } from "@meridian/contracts/mcp";
import { Laptop } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useConnectedApps, useDisconnectConnectedApp } from "@/client/query/useConnectedApps";
import { CopyableBlock } from "@/components/app/CopyableBlock";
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

// The label an MCP client sends as `clientInfo.name`, matched loosely. Order matters:
// "claude code" must win over "claude".
const KNOWN_APPS: ReadonlyArray<{
  match: (label: string) => boolean;
  mark: string;
  setup: SetupClient;
}> = [
  {
    match: (l) => l.startsWith("claude code") || l === "claude-code",
    mark: "CC",
    setup: "claude-code",
  },
  { match: (l) => l.startsWith("codex"), mark: "Cx", setup: "codex" },
  { match: (l) => l.startsWith("claude"), mark: "C", setup: "claude" },
  { match: (l) => l.startsWith("cursor"), mark: "Cu", setup: "other" },
  { match: (l) => l.startsWith("opencode"), mark: "OC", setup: "other" },
  { match: (l) => l.startsWith("windsurf"), mark: "W", setup: "other" },
  {
    match: (l) =>
      l.startsWith("vs code") || l.startsWith("vscode") || l.includes("visual studio code"),
    mark: "VS",
    setup: "other",
  },
];

function knownApp(app: ConnectedAppView) {
  const label = app.clientLabel.trim().toLowerCase();
  return KNOWN_APPS.find((known) => known.match(label)) ?? null;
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

type SetupStep = {
  lead?: ReactNode;
  block?: { text: string; linePrefix?: string; kind?: "code" | "prose" };
  note?: ReactNode;
};

function promptSteps(client: "claude-code" | "codex"): SetupStep[] {
  if (client === "claude-code") {
    return [
      {
        lead: <Trans>Paste this into Claude Code:</Trans>,
        block: {
          kind: "prose",
          text: `Set up Meridian Flow in this coding agent using the guide at ${PLUGIN_INSTALL_GUIDE_URL}. Install the Meridian Flow plugin, then start the Meridian Flow MCP sign-in so I can approve it in my browser.`,
        },
        note: (
          <Trans>Claude Code installs the plugin and opens your browser to approve access.</Trans>
        ),
      },
    ];
  }
  return [
    {
      lead: <Trans>Paste this into Codex:</Trans>,
      block: {
        kind: "prose",
        text: `Set up Meridian Flow in this coding agent using the guide at ${PLUGIN_INSTALL_GUIDE_URL}. Add the Meridian Flow MCP server, then start the Meridian Flow MCP sign-in so I can approve it in my browser.`,
      },
      note: <Trans>Codex adds Meridian Flow and opens your browser to approve access.</Trans>,
    },
  ];
}

function manualSteps(client: SetupClient, mcpUrl: string): SetupStep[] {
  switch (client) {
    case "claude-code":
      return [
        {
          lead: <Trans>Install the Meridian Flow plugin in Claude Code (recommended):</Trans>,
          block: {
            linePrefix: "›",
            text: "/plugin marketplace add haowjy/meridian-flow-plugin\n/plugin install meridian-flow@meridian-flow-plugin",
          },
        },
        {
          lead: <Trans>Or add only the MCP server, from your terminal:</Trans>,
          block: {
            linePrefix: "$",
            text: `claude mcp add --transport http meridian-flow ${mcpUrl}`,
          },
        },
        {
          note: (
            <Trans>
              To sign in, run <code className="font-mono">/mcp</code> in Claude Code and approve
              access in your browser. No API key to copy.
            </Trans>
          ),
        },
      ];
    case "codex":
      return [
        {
          lead: <Trans>Run in your terminal:</Trans>,
          block: {
            linePrefix: "$",
            text: `codex mcp add meridian-flow --url ${mcpUrl}\ncodex mcp login meridian-flow`,
          },
          note: <Trans>Approve access in the browser window that opens. No API key to copy.</Trans>,
        },
      ];
    case "claude":
      return [
        {
          block: { text: mcpUrl },
          note: <Trans>Paste into Claude Settings → Connectors → Add custom connector.</Trans>,
        },
      ];
    case "other":
      return [
        {
          block: { text: mcpUrl },
          note: <Trans>Streamable HTTP MCP endpoint with browser OAuth sign-in.</Trans>,
        },
      ];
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
                      <AppMark app={app} />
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

function AppMark({ app }: { app: ConnectedAppView }) {
  const known = knownApp(app);
  return (
    <span
      className="grid size-9 shrink-0 place-items-center rounded-md border border-border-subtle bg-ink-fill text-xs font-semibold tracking-tight text-foreground"
      aria-hidden
    >
      {known ? known.mark : <Laptop className="size-4 text-muted-foreground" />}
    </span>
  );
}

function ConnectAppPanel({ apps, now }: { apps: readonly ConnectedAppView[]; now: number }) {
  const [client, setClient] = useState<SetupClient>("claude-code");
  const [mode, setMode] = useState<SetupMode>("prompt");

  const mcpUrl = typeof window !== "undefined" ? `${window.location.origin}/mcp` : "/mcp";
  const promptClient = client === "claude-code" || client === "codex" ? client : null;
  const steps =
    promptClient && mode === "prompt" ? promptSteps(promptClient) : manualSteps(client, mcpUrl);
  const connectedByClient = new Map<SetupClient, ConnectedAppView>();
  for (const app of apps) {
    const bucket = knownApp(app)?.setup ?? "other";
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
        {promptClient ? (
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

      <div className="mt-3 flex flex-col gap-3 rounded-lg border border-border bg-card p-3">
        {steps.map((step, index) => (
          <div key={index} className="flex flex-col gap-1.5">
            {step.lead ? <p className="text-sm text-muted-foreground">{step.lead}</p> : null}
            {step.block ? (
              <CopyableBlock
                text={step.block.text}
                kind={step.block.kind}
                linePrefix={step.block.linePrefix}
              />
            ) : null}
            {step.note ? <p className="text-xs text-muted-foreground">{step.note}</p> : null}
          </div>
        ))}
        <div className="flex items-center gap-1.5 border-t border-border-subtle pt-2.5 text-xs text-muted-foreground">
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
