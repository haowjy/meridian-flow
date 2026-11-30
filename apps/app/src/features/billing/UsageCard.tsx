import { Trans } from "@lingui/react/macro";
import type { BillingBalanceResponse } from "@meridian/contracts/protocol";

import { useBillingBalance } from "@/client/query/useBilling";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Progress } from "@/components/ui/progress";
import { formatCredits } from "./format";

export type UsageCardVariant = "compact" | "full";

export function UsageCard({ variant }: { variant: UsageCardVariant }) {
  const balance = useBillingBalance();

  const shell =
    variant === "compact"
      ? "rounded-lg border border-border-subtle bg-ink-fill px-4 py-3"
      : "surface-card p-5";

  return (
    <div className={shell}>
      <p className="text-sm text-muted-foreground">
        <Trans>Credits</Trans>
      </p>
      {balance.data ? (
        <UsageBody data={balance.data} variant={variant} />
      ) : balance.isError ? (
        <InlineErrorRow
          className="mt-2 px-0"
          message={<Trans>Couldn’t load credits.</Trans>}
          onRetry={() => void balance.refetch()}
        />
      ) : (
        <p
          className={
            variant === "full"
              ? "mt-3 text-base text-muted-foreground"
              : "mt-1 text-sm text-muted-foreground"
          }
        >
          <Trans>Loading…</Trans>
        </p>
      )}
    </div>
  );
}

function UsageBody({ data, variant }: { data: BillingBalanceResponse; variant: UsageCardVariant }) {
  if (data.monthlyCredits.mode === "none") {
    return (
      <div className={variant === "full" ? "mt-2" : "mt-1"}>
        <span
          className={
            variant === "full"
              ? "text-4xl font-semibold tracking-tight text-foreground"
              : "text-xl font-semibold text-foreground"
          }
        >
          {formatCredits(data.extraCredits)}
        </span>
        <span
          className={
            variant === "full"
              ? "ml-2 text-base font-normal text-muted-foreground"
              : "ml-2 text-sm font-normal text-muted-foreground"
          }
        >
          <Trans>extra credits left</Trans>
        </span>
      </div>
    );
  }

  const { remaining, allowance, overBudget } = data.monthlyCredits;
  const left = formatCredits(remaining);
  const total = formatCredits(allowance);
  const extra = formatCredits(data.extraCredits);

  return (
    <div className={variant === "full" ? "mt-3" : "mt-2"}>
      <div className="flex items-baseline gap-2">
        <span
          className={
            variant === "full"
              ? "text-3xl font-semibold tracking-tight text-foreground"
              : "text-lg font-semibold text-foreground"
          }
        >
          <Trans>
            {left} of {total} monthly credits left
          </Trans>
        </span>
      </div>
      <Progress
        value={allowance > 0 ? (remaining / allowance) * 100 : 0}
        className={variant === "full" ? "mt-3 h-2" : "mt-2 h-1.5"}
      />
      {overBudget ? (
        <p className="mt-2 text-sm text-muted-foreground">
          <Trans>Over your monthly credits</Trans>
        </p>
      ) : null}
      {data.extraCredits > 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          <Trans>+ {extra} extra credits</Trans>
        </p>
      ) : null}
    </div>
  );
}
