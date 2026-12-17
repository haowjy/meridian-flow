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
  PROPERTY_ICON_CLASS,
  PropertyCheckbox,
  PropertyRow,
} from "@/components/properties/PropertyRow";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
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

function buildStatusMark(flowUse?: FlowUse, unknownMark?: string): ReactNode {
  if (flowUse === "ignores" || unknownMark) {
    const full = t`Meridian Flow does not currently support this property`;
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="shrink-0 whitespace-nowrap py-1 text-[0.6875rem] leading-4 text-muted-foreground">
            <Trans>Not supported</Trans>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-64">
          {full}
        </TooltipContent>
      </Tooltip>
    );
  }
  return null;
}

export function DefinitionPropertyRow({
  icon,
  label,
  labelHtmlFor,
  labelDescription,
  summary,
  mutedSummary = false,
  fieldId,
  open = false,
  interactive = true,
  onToggle,
  findings,
  badgeFindings,
  flowUse,
  unknownMark,
  flashed = false,
  onRemove,
  removeLabel,
  removeDisabled = false,
  reserveRemoveSlot = false,
  rowRef,
  indent = false,
  children,
}: {
  icon?: ReactNode;
  label: ReactNode;
  labelHtmlFor?: string;
  labelDescription?: string;
  summary?: ReactNode;
  mutedSummary?: boolean;
  fieldId: string;
  open?: boolean;
  interactive?: boolean;
  onToggle?: () => void;
  findings?: readonly AgentFinding[];
  badgeFindings?: readonly AgentFinding[];
  flowUse?: FlowUse;
  unknownMark?: string;
  flashed?: boolean;
  onRemove?: () => void;
  removeLabel?: string;
  removeDisabled?: boolean;
  reserveRemoveSlot?: boolean;
  rowRef?: Ref<HTMLDivElement>;
  indent?: boolean;
  children: ReactNode;
}) {
  const ignored = flowUse === "ignores";
  const indicator = badgeFindings ?? findings;
  const hasError = indicator?.some((f) => f.severity === "error") ?? false;
  const hasWarning = !hasError && (indicator?.some((f) => f.severity === "warning") ?? false);
  const firstSentence = indicator?.[0] ? findingSentence(indicator[0]) : undefined;

  const badgeIcon =
    hasError || hasWarning ? (
      <span
        className={cn(
          "inline-flex shrink-0 items-center gap-1 text-[0.6875rem] font-medium",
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

  const trailingBadge =
    badgeIcon && firstSentence ? (
      <Tooltip>
        <TooltipTrigger asChild>{badgeIcon}</TooltipTrigger>
        <TooltipContent side="top" className="max-w-64">
          {firstSentence}
        </TooltipContent>
      </Tooltip>
    ) : (
      badgeIcon
    );

  return (
    <PropertyRow
      rowRef={rowRef}
      icon={icon}
      label={label}
      labelHtmlFor={labelHtmlFor}
      labelDescription={labelDescription}
      summary={summary}
      mutedSummary={mutedSummary || ignored || Boolean(unknownMark)}
      fieldId={fieldId}
      open={open}
      interactive={interactive}
      onToggle={onToggle}
      statusMark={buildStatusMark(flowUse, unknownMark)}
      trailingBadge={trailingBadge}
      onRemove={onRemove}
      removeLabel={removeLabel}
      removeDisabled={removeDisabled}
      reserveRemoveSlot={reserveRemoveSlot}
      footer={<FieldFindings findings={findings} className="px-2 pb-1" />}
      indent={indent}
      style={flashed ? FLASH_STYLE : undefined}
      className={flashed ? "meridian-agent-flash" : undefined}
    >
      {children}
    </PropertyRow>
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
    <div className={cn("mt-1 space-y-0.5", className)}>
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
