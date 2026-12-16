import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import { AlertTriangle, CircleAlert } from "lucide-react";
import type { CSSProperties, ReactNode, Ref } from "react";
import { FLASH_MS } from "@/core/editor/extensions/agent-edit-flash";
import { cn } from "@/lib/utils";
import { findingSentence } from "../findings";
import type { FlowUse } from "./flow-use";

const FLASH_STYLE = { "--agent-flash-ms": `${FLASH_MS}ms` } as CSSProperties;

export function PropertyFieldRow({
  label,
  summary,
  mutedSummary = false,
  fieldId,
  open,
  onToggle,
  findings,
  badgeFindings,
  flowUse,
  ignoredTooltip,
  unknownMark,
  flashed = false,
  rowRef,
  indent = false,
  children,
}: {
  label: ReactNode;
  summary: ReactNode;
  mutedSummary?: boolean;
  fieldId: string;
  open: boolean;
  onToggle: () => void;
  findings?: readonly AgentFinding[];
  badgeFindings?: readonly AgentFinding[];
  flowUse?: FlowUse;
  ignoredTooltip?: string;
  unknownMark?: string;
  flashed?: boolean;
  rowRef?: Ref<HTMLDivElement>;
  indent?: boolean;
  children: ReactNode;
}) {
  const ignored = flowUse === "ignores";
  const indicator = badgeFindings ?? findings;
  const hasError = indicator?.some((f) => f.severity === "error") ?? false;
  const hasWarning = !hasError && (indicator?.some((f) => f.severity === "warning") ?? false);
  const firstSentence = indicator?.[0] ? findingSentence(indicator[0]) : undefined;

  return (
    <div
      ref={rowRef}
      data-definition-field={fieldId}
      data-field-open={open || undefined}
      style={flashed ? FLASH_STYLE : undefined}
      className={cn("rounded-sm", indent && "pl-3", flashed && "meridian-agent-flash")}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn(
          "focus-ring flex w-full cursor-pointer items-baseline gap-3 rounded-sm px-2 py-1 text-left text-xs transition-colors max-md:min-h-10 max-md:items-center coarse:min-h-10 coarse:items-center",
          open ? "bg-ink-fill/70 text-foreground" : "hover:bg-ink-fill/60",
        )}
      >
        <span className="w-28 shrink-0 truncate text-muted-foreground @max-sm/definition:w-24">
          {label}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            mutedSummary || ignored || unknownMark ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {summary}
        </span>
        {ignored ? (
          <span
            title={ignoredTooltip ?? t`It applies when this Agent runs in another tool.`}
            className="shrink-0 text-[0.6875rem] text-muted-foreground"
          >
            <Trans>Flow doesn't use this</Trans>
          </span>
        ) : unknownMark ? (
          <span title={unknownMark} className="shrink-0 text-[0.6875rem] text-muted-foreground">
            <Trans>Mars doesn't read this</Trans>
          </span>
        ) : null}
        {!open && (hasError || hasWarning) ? (
          <span
            title={firstSentence}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 self-center text-[0.6875rem] font-medium",
              hasError ? "text-destructive" : "text-warning-ink",
            )}
          >
            {hasError ? (
              <CircleAlert aria-hidden className="size-3.5" />
            ) : (
              <AlertTriangle aria-hidden className="size-3.5" />
            )}
            <span className="sr-only">
              {hasError ? t`Error on this field` : t`Warning on this field`}
            </span>
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          data-definition-field-editor={fieldId}
          className="mt-0.5 mb-1.5 rounded-md border border-border-subtle bg-card px-2.5 py-2"
        >
          {children}
          <FieldFindings findings={findings} />
        </div>
      ) : null}
    </div>
  );
}

export function FieldFindings({
  findings,
  className,
}: {
  findings: readonly AgentFinding[] | undefined;
  className?: string;
}) {
  if (!findings?.length) return null;
  return (
    <div className={cn("mt-1.5 space-y-0.5", className)}>
      {findings.map((finding, index) => (
        <p
          key={`${finding.code}:${finding.path.join(".")}:${index}`}
          className={cn(
            "text-xs leading-4",
            finding.severity === "error"
              ? "text-destructive"
              : finding.severity === "warning"
                ? "text-warning-ink"
                : "text-muted-foreground",
          )}
        >
          {findingSentence(finding)}
        </p>
      ))}
    </div>
  );
}

export function UnaddressableRowNotice() {
  return (
    <p className="mt-1.5 text-xs leading-4 text-warning-ink">
      <Trans>This value can't be edited here.</Trans>
    </p>
  );
}
