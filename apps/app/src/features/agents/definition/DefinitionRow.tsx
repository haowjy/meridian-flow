import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import type { FieldShape } from "@meridian-flow/mars-schema";
import {
  AlertTriangle,
  AlignLeft,
  Braces,
  Check,
  CheckSquare,
  CircleAlert,
  CircleChevronDown,
  Hash,
  List,
  type LucideIcon,
} from "lucide-react";
import type { CSSProperties, ReactNode, Ref } from "react";
import { FLASH_MS } from "@/core/editor/extensions/agent-edit-flash";
import { cn } from "@/lib/utils";
import { findingSentence } from "../findings";
import type { FlowUse } from "./flow-use";

const FLASH_STYLE = { "--agent-flash-ms": `${FLASH_MS}ms` } as CSSProperties;

export const PROPERTY_ICON_CLASS = "size-3.5 shrink-0 text-muted-foreground";

export function fieldIconComponentForShape(shape?: FieldShape): LucideIcon {
  switch (shape?.type) {
    case "bool":
      return CheckSquare;
    case "enum":
      return CircleChevronDown;
    case "list":
      return List;
    case "map":
    case "object":
      return Braces;
    case "string":
      return AlignLeft;
    default:
      return AlignLeft;
  }
}

export function fieldIconForShape(shape?: FieldShape): ReactNode {
  const Icon = fieldIconComponentForShape(shape);
  return <Icon aria-hidden className={PROPERTY_ICON_CLASS} />;
}

export function fieldIconForValue(value: unknown, shape?: FieldShape): ReactNode {
  if (shape && shape.type !== "any") return fieldIconForShape(shape);
  if (typeof value === "boolean") {
    return <CheckSquare aria-hidden className={PROPERTY_ICON_CLASS} />;
  }
  if (typeof value === "number") {
    return <Hash aria-hidden className={PROPERTY_ICON_CLASS} />;
  }
  if (Array.isArray(value)) {
    return <List aria-hidden className={PROPERTY_ICON_CLASS} />;
  }
  if (value !== null && typeof value === "object") {
    return <Braces aria-hidden className={PROPERTY_ICON_CLASS} />;
  }
  return <AlignLeft aria-hidden className={PROPERTY_ICON_CLASS} />;
}

export function PropertyCheckbox({
  id,
  checked,
  disabled,
  readOnly,
  ariaLabel,
  onCheckedChange,
}: {
  id?: string;
  checked: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  ariaLabel: string;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        aria-label={ariaLabel}
        aria-readonly={readOnly || undefined}
        disabled={disabled}
        onChange={(event) => {
          if (disabled || readOnly) return;
          onCheckedChange(event.target.checked);
        }}
        className={cn(
          "focus-ring peer size-4 shrink-0 cursor-pointer appearance-none rounded-[4px] border transition-colors disabled:cursor-not-allowed disabled:opacity-50",
          checked
            ? "border-primary bg-primary"
            : "border-border-strong bg-transparent hover:border-foreground/50",
        )}
      />
      {checked ? (
        <Check
          aria-hidden
          className="pointer-events-none absolute size-3 stroke-[2.75] text-primary-foreground"
        />
      ) : null}
    </span>
  );
}

export function PropertyFieldRow({
  icon,
  label,
  summary,
  mutedSummary = false,
  clampLines = 1,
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
  icon?: ReactNode;
  label: ReactNode;
  summary: ReactNode;
  mutedSummary?: boolean;
  clampLines?: 1 | 2;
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

  const statusMark = ignored ? (
    <span
      title={ignoredTooltip ?? t`It applies when this Agent runs in another tool.`}
      className="shrink-0 py-1 text-[0.6875rem] leading-4 text-muted-foreground"
    >
      <Trans>Flow doesn't use this</Trans>
    </span>
  ) : unknownMark ? (
    <span
      title={unknownMark}
      className="shrink-0 py-1 text-[0.6875rem] leading-4 text-muted-foreground"
    >
      <Trans>Mars doesn't read this</Trans>
    </span>
  ) : null;

  return (
    <div
      ref={rowRef}
      data-definition-field={fieldId}
      data-field-open={open || undefined}
      style={flashed ? FLASH_STYLE : undefined}
      className={cn("rounded-sm", indent && "pl-3", flashed && "meridian-agent-flash")}
    >
      {open ? (
        <div
          data-definition-field-editor={fieldId}
          className="flex w-full items-start gap-2 rounded-sm px-1.5 py-0.5 text-xs @max-sm/frontmatter:flex-col @max-sm/frontmatter:items-stretch @max-sm/frontmatter:gap-1"
        >
          <button
            type="button"
            aria-expanded={true}
            onClick={onToggle}
            className="focus-ring flex w-36 shrink-0 cursor-pointer items-center gap-2 rounded-sm py-1 text-left leading-4 text-muted-foreground transition-colors hover:text-foreground @max-sm/frontmatter:w-auto @max-sm/frontmatter:py-0"
          >
            {icon}
            <span className="min-w-0 truncate">{label}</span>
          </button>
          <div className="min-w-0 flex-1">
            {children}
            {statusMark ? <div className="mt-1 px-2">{statusMark}</div> : null}
            <FieldFindings findings={findings} className="px-2" />
          </div>
        </div>
      ) : (
        <button
          type="button"
          aria-expanded={false}
          onClick={onToggle}
          className="focus-ring flex w-full cursor-pointer items-start gap-2 rounded-sm px-1.5 py-0.5 text-left text-xs transition-colors hover:bg-ink-fill/70 max-md:min-h-10 max-md:items-center coarse:min-h-10 coarse:items-center"
        >
          <span className="flex w-36 shrink-0 items-center gap-2 py-1 leading-4 text-muted-foreground @max-sm/frontmatter:w-28">
            {icon}
            <span className="min-w-0 truncate">{label}</span>
          </span>
          <span
            className={cn(
              "min-w-0 flex-1 rounded-md border border-transparent px-2 py-1 leading-4",
              clampLines === 1 && "truncate",
              mutedSummary || ignored || unknownMark ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {clampLines === 2 ? (
              <span className="line-clamp-2 whitespace-normal break-words">{summary}</span>
            ) : (
              summary
            )}
          </span>
          {statusMark}
          {hasError || hasWarning ? (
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
      )}
    </div>
  );
}

export function PropertyInlineRow({
  icon,
  label,
  labelHtmlFor,
  fieldId,
  findings,
  flowUse,
  ignoredTooltip,
  unknownMark,
  flashed = false,
  rowRef,
  indent = false,
  trailing,
  children,
}: {
  icon?: ReactNode;
  label: ReactNode;
  labelHtmlFor?: string;
  fieldId: string;
  findings?: readonly AgentFinding[];
  flowUse?: FlowUse;
  ignoredTooltip?: string;
  unknownMark?: string;
  flashed?: boolean;
  rowRef?: Ref<HTMLDivElement>;
  indent?: boolean;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  const ignored = flowUse === "ignores";
  const statusMark = ignored ? (
    <span
      title={ignoredTooltip ?? t`It applies when this Agent runs in another tool.`}
      className="shrink-0 py-1 text-[0.6875rem] leading-4 text-muted-foreground"
    >
      <Trans>Flow doesn't use this</Trans>
    </span>
  ) : unknownMark ? (
    <span
      title={unknownMark}
      className="shrink-0 py-1 text-[0.6875rem] leading-4 text-muted-foreground"
    >
      <Trans>Mars doesn't read this</Trans>
    </span>
  ) : null;

  return (
    <div
      ref={rowRef}
      data-definition-field={fieldId}
      style={flashed ? FLASH_STYLE : undefined}
      className={cn("group rounded-sm", indent && "pl-3", flashed && "meridian-agent-flash")}
    >
      <div className="flex w-full items-center gap-2 rounded-sm px-1.5 py-0.5 text-xs transition-colors hover:bg-ink-fill/70 max-md:min-h-10 coarse:min-h-10">
        {labelHtmlFor ? (
          <label
            htmlFor={labelHtmlFor}
            className="flex w-36 shrink-0 cursor-pointer items-center gap-2 py-1 leading-4 text-muted-foreground @max-sm/frontmatter:w-28"
          >
            {icon}
            <span className="min-w-0 truncate">{label}</span>
          </label>
        ) : (
          <span className="flex w-36 shrink-0 items-center gap-2 py-1 leading-4 text-muted-foreground @max-sm/frontmatter:w-28">
            {icon}
            <span className="min-w-0 truncate">{label}</span>
          </span>
        )}
        <div className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1">{children}</div>
        {statusMark}
        {trailing}
      </div>
      <FieldFindings findings={findings} className="px-1.5 pb-1" />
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
