import { Trans } from "@lingui/react/macro";
import { useId, useState } from "react";

import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { creditsForUsd, equalsUsd, formatUsd, toInputValue, validateAmount } from "./amount";
import { formatCredits } from "./format";

export interface ExtraUsageAmountOptions {
  minUsd: string;
  maxUsd: string;
  defaultUsd: string;
  presetsUsd: string[];
  creditsPerUsd: number;
}

interface ExtraUsagePickerProps {
  amountOptions: ExtraUsageAmountOptions;
  disabled: boolean;
  pending?: boolean;
  errorMessage?: string | null;
  onRetry?: () => void;
  onPurchase: (amountUsd: string) => void;
}

export function ExtraUsagePicker({
  amountOptions,
  disabled,
  pending = false,
  errorMessage,
  onRetry,
  onPurchase,
}: ExtraUsagePickerProps) {
  const [amount, setAmount] = useState<string>(() => toInputValue(amountOptions.defaultUsd));
  const inputId = useId();
  const hintId = useId();

  const validation = validateAmount(amount, amountOptions);
  const usd = validation.ok ? formatUsd(validation.amountUsd) : "";
  const credits = validation.ok
    ? formatCredits(creditsForUsd(validation.amountUsd, amountOptions.creditsPerUsd))
    : "";
  const canPurchase = validation.ok && !disabled && !pending;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {amountOptions.presetsUsd.map((preset) => {
          const selected = equalsUsd(preset, amount);
          return (
            <button
              key={preset}
              type="button"
              aria-pressed={selected}
              disabled={disabled}
              onClick={() => setAmount(toInputValue(preset))}
              className={cn(
                "focus-ring interactive inline-flex h-8 items-center justify-center rounded-md border border-border bg-card px-3 text-sm font-medium tabular-nums transition-colors",
                "disabled:cursor-not-allowed disabled:opacity-50",
                selected ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {formatUsd(preset)}
            </button>
          );
        })}
      </div>

      <div className="flex flex-col gap-1.5 text-sm">
        <label htmlFor={inputId} className="text-muted-foreground">
          <Trans>Custom amount (USD)</Trans>
        </label>
        <div className="relative">
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground"
          >
            $
          </span>
          <Input
            id={inputId}
            type="text"
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            disabled={disabled}
            aria-invalid={!validation.ok && amount.trim() !== ""}
            aria-describedby={hintId}
            className="pl-7 tabular-nums"
            placeholder={toInputValue(amountOptions.defaultUsd)}
          />
        </div>
      </div>

      <Button
        type="button"
        className="w-full"
        disabled={!canPurchase}
        aria-busy={pending || undefined}
        onClick={() => {
          if (validation.ok) onPurchase(validation.amountUsd);
        }}
      >
        {pending ? <Trans>Opening checkout…</Trans> : <Trans>Buy extra credits</Trans>}
      </Button>

      {validation.ok ? (
        <p className="text-sm text-foreground tabular-nums">
          <Trans>
            {usd} → {credits} extra credits
          </Trans>
        </p>
      ) : null}

      <p
        id={hintId}
        className={cn("text-xs", validation.ok ? "text-muted-foreground" : "text-destructive")}
      >
        {validation.ok ? (
          <Trans>
            Between {formatUsd(amountOptions.minUsd)} and {formatUsd(amountOptions.maxUsd)}.
          </Trans>
        ) : validation.reason === "below-min" ? (
          <Trans>Minimum is {formatUsd(amountOptions.minUsd)}.</Trans>
        ) : validation.reason === "above-max" ? (
          <Trans>Maximum is {formatUsd(amountOptions.maxUsd)}.</Trans>
        ) : (
          <Trans>Enter an amount in USD.</Trans>
        )}
      </p>

      {errorMessage ? <InlineErrorRow message={errorMessage} onRetry={onRetry} /> : null}
    </div>
  );
}
