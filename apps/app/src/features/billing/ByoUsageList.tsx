import { Trans } from "@lingui/react/macro";
import type { BillingByoUsageEntry } from "@meridian/contracts/protocol";
import { useBillingByoUsage } from "@/client/query/useBilling";
import { useModelOptions } from "@/client/query/useModelOptions";
import { useAnthropicProvider } from "@/client/query/useProviders";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { role } from "@/components/ui/roles";
import { i18n } from "@/lib/i18n";

function formatListPriceUsd(raw: string): string {
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value) || value <= 0) {
    return new Intl.NumberFormat(i18n.locale, {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(0);
  }
  if (value < 0.0001) return "<$0.0001";
  return new Intl.NumberFormat(i18n.locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: value < 0.01 ? 4 : 2,
    maximumFractionDigits: 4,
  }).format(value);
}

function formatEntryDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(i18n.locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function ByoUsageList({ variant }: { variant: "compact" | "full" }) {
  const usage = useBillingByoUsage();
  const models = useModelOptions();
  const anthropic = useAnthropicProvider();

  const entries = usage.data?.entries ?? [];
  const hasConnectedKey = anthropic.account?.apiKey !== null;

  if (variant === "compact" && !usage.isError && entries.length === 0) {
    return null;
  }
  if (variant === "full" && !usage.isError && entries.length === 0 && !hasConnectedKey) {
    return null;
  }

  const shown = entries.slice(0, variant === "compact" ? 5 : 12);
  const modelNameOf = (id: string) =>
    models.data?.models.find((option) => option.id === id)?.name ?? id;

  const shell =
    variant === "compact"
      ? "rounded-lg border border-border-subtle bg-ink-fill px-4 py-3"
      : "surface-card p-5";

  return (
    <section className={shell}>
      <div className="flex items-baseline justify-between gap-3">
        <h2
          className={
            variant === "compact" ? "text-sm font-medium text-foreground" : role.sectionHeading
          }
        >
          <Trans>Your API key usage</Trans>
        </h2>
        <span className="text-xs text-muted-foreground">
          <Trans>Estimated list price</Trans>
        </span>
      </div>

      {usage.isError ? (
        <InlineErrorRow
          className="mt-3 px-0"
          message={<Trans>Couldn’t load API key usage.</Trans>}
          onRetry={() => void usage.refetch()}
        />
      ) : (
        <div className="mt-2 divide-y divide-border-subtle">
          {shown.map((entry) => (
            <ByoUsageRow key={entry.id} entry={entry} modelLabel={modelNameOf(entry.model)} />
          ))}
          {usage.data && shown.length === 0 ? (
            <p className={role.emptyLine}>
              <Trans>No turns on your API key yet.</Trans>
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}

function ByoUsageRow({ entry, modelLabel }: { entry: BillingByoUsageEntry; modelLabel: string }) {
  const dateLabel = formatEntryDate(entry.createdAt);
  return (
    <div className="flex items-center justify-between gap-4 py-2 text-sm">
      <div className="min-w-0">
        <p className="truncate font-medium text-foreground">{modelLabel}</p>
        <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
          <span>
            <Trans>Your API key</Trans>
          </span>
          {dateLabel ? <span>{dateLabel}</span> : null}
        </div>
      </div>
      <div className="shrink-0 text-right">
        <p className="font-medium tabular-nums text-foreground">
          {formatListPriceUsd(entry.estimatedListPriceUsd)}
        </p>
        <p className="text-xs text-muted-foreground">
          <Trans>$0 Flow credits</Trans>
        </p>
      </div>
    </div>
  );
}
