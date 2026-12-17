import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import type { FieldShape } from "@meridian-flow/mars-schema";
import {
  AlertTriangle,
  AlignLeft,
  Braces,
  CheckSquare,
  CircleAlert,
  CircleChevronDown,
  Hash,
  List,
  type LucideIcon,
} from "lucide-react";
import type { CSSProperties, ReactNode, Ref } from "react";
import {
  PropertyFieldRow as BasePropertyFieldRow,
  PropertyInlineRow as BasePropertyInlineRow,
  PROPERTY_ICON_CLASS,
  PropertyCheckbox,
} from "@/components/properties/PropertyRow";
import { FLASH_MS } from "@/core/editor/extensions/agent-edit-flash";
import { cn } from "@/lib/utils";
import { findingSentence } from "../findings";
import type { FlowUse } from "./flow-use";

export { PROPERTY_ICON_CLASS, PropertyCheckbox };

const FLASH_STYLE = { "--agent-flash-ms": `${FLASH_MS}ms` } as CSSProperties;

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

function buildStatusMark(
  flowUse?: FlowUse,
  ignoredTooltip?: string,
  unknownMark?: string,
): ReactNode {
  if (flowUse === "ignores") {
    return (
      <span
        title={ignoredTooltip ?? t`It applies when this Agent runs in another tool.`}
        className="shrink-0 py-1 text-[0.6875rem] leading-4 text-muted-foreground"
      >
        <Trans>Flow doesn't use this</Trans>
      </span>
    );
  }
  if (unknownMark) {
    return (
      <span
        title={unknownMark}
        className="shrink-0 py-1 text-[0.6875rem] leading-4 text-muted-foreground"
      >
        <Trans>Mars doesn't read this</Trans>
      </span>
    );
  }
  return null;
}

export function PropertyFieldRow({
  icon,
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
  icon?: ReactNode;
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

  const trailingBadge =
    hasError || hasWarning ? (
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
    ) : null;

  return (
    <BasePropertyFieldRow
      rowRef={rowRef}
      icon={icon}
      label={label}
      summary={summary}
      mutedSummary={mutedSummary || ignored || Boolean(unknownMark)}
      fieldId={fieldId}
      open={open}
      onToggle={onToggle}
      statusMark={buildStatusMark(flowUse, ignoredTooltip, unknownMark)}
      trailingBadge={trailingBadge}
      footer={<FieldFindings findings={findings} className="px-2" />}
      indent={indent}
      style={flashed ? FLASH_STYLE : undefined}
      className={flashed ? "meridian-agent-flash" : undefined}
    >
      {children}
    </BasePropertyFieldRow>
  );
}

export function PropertyInlineRow({
  icon,
  label,
  labelHtmlFor,
  fieldId,
  interactive = true,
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
  interactive?: boolean;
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
  return (
    <BasePropertyInlineRow
      rowRef={rowRef}
      icon={icon}
      label={label}
      labelHtmlFor={labelHtmlFor}
      fieldId={fieldId}
      interactive={interactive}
      statusMark={buildStatusMark(flowUse, ignoredTooltip, unknownMark)}
      trailing={trailing}
      footer={<FieldFindings findings={findings} className="px-1.5 pb-1" />}
      indent={indent}
      style={flashed ? FLASH_STYLE : undefined}
      className={flashed ? "meridian-agent-flash" : undefined}
    >
      {children}
    </BasePropertyInlineRow>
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
