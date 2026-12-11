import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  MAX_PROVIDER_API_KEY_LENGTH,
  type ProviderApiKeyView,
} from "@meridian/contracts/providers";
import { ExternalLink, TriangleAlert } from "lucide-react";
import { type FormEvent, useState } from "react";
import {
  useAnthropicProvider,
  useCheckProviderApiKey,
  useRemoveProviderApiKey,
  useRestoreProviderApiKey,
  useSaveProviderApiKey,
  useSetProviderRouting,
} from "@/client/query/useProviders";
import { dismissFailure, notifyFailure, notifyNotice } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { role } from "@/components/ui/roles";
import { i18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const CLAUDE_CONSOLE_KEYS_URL = "https://console.anthropic.com/settings/keys";
const REMOVE_UNDO_NOTICE_KEY = "anthropic-key-removed";
const REMOVE_UNDO_DURATION_MS = 10_000;

function formatCheckedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const elapsedMs = Date.now() - date.getTime();
  if (elapsedMs < 60_000) return t`Checked just now`;
  const formatted = new Intl.DateTimeFormat(i18n.locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
  return t`Checked ${formatted}`;
}

export function AiAccountsSection() {
  const provider = useAnthropicProvider();
  const saveKey = useSaveProviderApiKey("anthropic");
  const checkKey = useCheckProviderApiKey("anthropic");
  const removeKey = useRemoveProviderApiKey("anthropic");
  const restoreKey = useRestoreProviderApiKey("anthropic");
  const setRouting = useSetProviderRouting("anthropic");

  const [editing, setEditing] = useState(false);
  const [draftKey, setDraftKey] = useState("");

  const account = provider.account;
  const route = account?.route ?? "flow";
  const apiKey = account?.apiKey ?? null;
  const trimmedDraft = draftKey.trim();
  const keyTooLong = trimmedDraft.length > MAX_PROVIDER_API_KEY_LENGTH;
  const busy =
    saveKey.isPending ||
    checkKey.isPending ||
    removeKey.isPending ||
    restoreKey.isPending ||
    setRouting.isPending;

  const openEditor = () => {
    dismissFailure(REMOVE_UNDO_NOTICE_KEY);
    saveKey.reset();
    setDraftKey("");
    setEditing(true);
  };

  const closeEditor = () => {
    saveKey.reset();
    setDraftKey("");
    setEditing(false);
  };

  const saveDraftKey = () => {
    if (!trimmedDraft || keyTooLong || saveKey.isPending) return;
    dismissFailure(REMOVE_UNDO_NOTICE_KEY);
    saveKey.mutate(trimmedDraft, {
      onSuccess: () => {
        setDraftKey("");
        setEditing(false);
      },
    });
  };

  const submitKey = (event: FormEvent) => {
    event.preventDefault();
    saveDraftKey();
  };

  const switchRoute = (next: "flow" | "api_key") => {
    setRouting.reset();
    setRouting.mutate(next);
  };

  const handleCheck = () => {
    checkKey.reset();
    checkKey.mutate();
  };

  const handleRemove = () => {
    removeKey.reset();
    removeKey.mutate(undefined, {
      onSuccess: (result) => {
        setEditing(false);
        setDraftKey("");
        if (result.undoToken) {
          const undoToken = result.undoToken;
          notifyNotice({
            key: REMOVE_UNDO_NOTICE_KEY,
            title: t`Anthropic API key removed.`,
            durationMs: REMOVE_UNDO_DURATION_MS,
            action: {
              label: t`Undo`,
              run: () => {
                restoreKey.mutate(undoToken, {
                  onError: (error) => {
                    notifyFailure({
                      key: "anthropic-key-restore",
                      title: t`Couldn't restore this key.`,
                      reason: t`Add it again`,
                      brief: true,
                      detail: error instanceof Error ? error.message : String(error),
                    });
                  },
                });
              },
            },
          });
        }
      },
    });
  };

  const actionError = checkKey.isError
    ? { message: t`Couldn't check this key.`, retry: handleCheck }
    : removeKey.isError
      ? { message: t`Couldn't remove this key.`, retry: handleRemove }
      : setRouting.isError
        ? {
            message: t`Couldn't update billing for Claude models.`,
            retry: () => {
              if (setRouting.variables) switchRoute(setRouting.variables);
            },
          }
        : null;

  return (
    <div>
      <header className="mb-5">
        <h2 className={role.sectionHeading}>
          <Trans>AI accounts</Trans>
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Choose how Claude models are billed.</Trans>
        </p>
      </header>

      {provider.isError && !provider.data ? (
        <InlineErrorRow
          message={t`Couldn't load AI accounts.`}
          onRetry={() => void provider.refetch()}
          className="px-0"
        />
      ) : provider.isPending ? (
        <p className={role.emptyLine}>
          <Trans>Loading AI accounts…</Trans>
        </p>
      ) : (
        <section aria-label={t`Claude models`} className="space-y-3">
          <h3 className={role.groupLabel}>
            <Trans>Claude models</Trans>
          </h3>

          <article
            className={cn(
              "rounded-lg border px-4 py-3.5",
              route === "flow" ? "border-border bg-card" : "border-border-subtle bg-ink-fill",
            )}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">
                  <Trans>Flow credits</Trans>
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  <Trans>Uses your Flow credit balance.</Trans>
                </p>
              </div>
              {route === "flow" ? (
                <StatusBadge active label={t`Active`} />
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  aria-busy={
                    setRouting.isPending && setRouting.variables === "flow" ? true : undefined
                  }
                  onClick={() => switchRoute("flow")}
                >
                  <Trans>Use Flow credits</Trans>
                </Button>
              )}
            </div>
          </article>

          <article
            className={cn(
              "rounded-lg border px-4 py-3.5",
              route === "api_key" && apiKey
                ? "border-border bg-card"
                : "border-border-subtle bg-ink-fill",
            )}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">
                  <Trans>Anthropic API key</Trans>
                </p>
                {!apiKey && !editing ? (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    <Trans>Model usage bills directly to Anthropic.</Trans>
                  </p>
                ) : null}
              </div>
              {apiKey ? (
                <StatusBadge
                  active={route === "api_key"}
                  label={route === "api_key" ? t`Active` : t`Paused`}
                />
              ) : null}
            </div>

            {editing ? (
              <form onSubmit={submitKey} className="mt-3 space-y-2.5">
                <Input
                  type="password"
                  value={draftKey}
                  onChange={(event) => {
                    if (saveKey.isError) saveKey.reset();
                    setDraftKey(event.target.value);
                  }}
                  placeholder="sk-ant-..."
                  aria-label={t`Anthropic API key`}
                  aria-invalid={keyTooLong || undefined}
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus
                  disabled={saveKey.isPending}
                />
                {keyTooLong ? (
                  <p role="alert" className="text-xs text-destructive">
                    <Trans>
                      API key is too long (maximum {MAX_PROVIDER_API_KEY_LENGTH} characters).
                    </Trans>
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="submit"
                    size="sm"
                    disabled={trimmedDraft.length === 0 || keyTooLong || saveKey.isPending}
                    aria-busy={saveKey.isPending || undefined}
                  >
                    {saveKey.isPending ? <Trans>Saving…</Trans> : <Trans>Save</Trans>}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={saveKey.isPending}
                    onClick={closeEditor}
                  >
                    <Trans>Cancel</Trans>
                  </Button>
                </div>
                {saveKey.isError && !keyTooLong ? (
                  <InlineErrorRow
                    className="px-0"
                    message={t`Couldn't save this key.`}
                    onRetry={saveDraftKey}
                  />
                ) : null}
              </form>
            ) : apiKey ? (
              <div className="mt-2.5 space-y-3">
                <ApiKeyStatus apiKey={apiKey} checking={checkKey.isPending} />
                <div className="flex flex-wrap items-center gap-2">
                  {route === "flow" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      aria-busy={
                        setRouting.isPending && setRouting.variables === "api_key"
                          ? true
                          : undefined
                      }
                      onClick={() => switchRoute("api_key")}
                    >
                      <Trans>Use this key</Trans>
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    aria-busy={checkKey.isPending || undefined}
                    onClick={handleCheck}
                  >
                    {checkKey.isPending ? <Trans>Checking…</Trans> : <Trans>Check</Trans>}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={openEditor}
                  >
                    <Trans>Replace</Trans>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-destructive hover:text-destructive"
                    disabled={busy}
                    aria-busy={removeKey.isPending || undefined}
                    onClick={handleRemove}
                  >
                    {removeKey.isPending ? <Trans>Removing…</Trans> : <Trans>Remove</Trans>}
                  </Button>
                </div>
                {actionError ? (
                  <InlineErrorRow
                    className="px-0"
                    message={actionError.message}
                    onRetry={actionError.retry}
                  />
                ) : null}
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <Button type="button" size="sm" variant="outline" onClick={openEditor}>
                  <Trans>Add API key</Trans>
                </Button>
                <a
                  href={CLAUDE_CONSOLE_KEYS_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="focus-ring inline-flex items-center gap-1 rounded-sm text-xs font-medium text-jade-text underline-offset-2 hover:underline"
                >
                  <Trans>Get a key from Claude Console</Trans>
                  <ExternalLink className="size-3" aria-hidden />
                </a>
              </div>
            )}
          </article>
        </section>
      )}
    </div>
  );
}

function StatusBadge({ active, label }: { active: boolean; label: string }) {
  return (
    <span
      aria-current={active ? "true" : undefined}
      className={cn(
        "shrink-0 rounded-md px-2 py-0.5 text-xs font-medium",
        active ? "bg-ink-fill-strong text-jade-text" : "bg-ink-fill text-muted-foreground",
      )}
    >
      {label}
    </span>
  );
}

function ApiKeyStatus({ apiKey, checking }: { apiKey: ProviderApiKeyView; checking: boolean }) {
  const checkedLabel = apiKey.checkedAt ? formatCheckedAt(apiKey.checkedAt) : null;

  return (
    <div className="space-y-1">
      <p className="font-mono text-xs text-muted-foreground">{apiKey.keyHint}</p>
      {checking || apiKey.status === "unchecked" ? (
        <p className="text-xs text-muted-foreground">
          <Trans>Checking key…</Trans>
        </p>
      ) : apiKey.status === "accepted" ? (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
          <span className="font-medium text-jade-text">
            <Trans>Key accepted</Trans>
          </span>
          {checkedLabel ? <span className="text-muted-foreground">{checkedLabel}</span> : null}
        </div>
      ) : apiKey.status === "invalid" ? (
        <p className="flex items-start gap-1.5 text-xs text-destructive">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{apiKey.statusReason ?? t`Anthropic rejected this key.`}</span>
        </p>
      ) : (
        <p className="flex items-start gap-1.5 text-xs text-warning-ink">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            {apiKey.statusReason ??
              (apiKey.status === "out_of_credit"
                ? t`Your Anthropic account is out of credit.`
                : t`Couldn't reach Anthropic to check this key.`)}
          </span>
        </p>
      )}
    </div>
  );
}
