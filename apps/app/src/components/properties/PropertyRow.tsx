import { t } from "@lingui/core/macro";
import { Check, Info, Trash2 } from "lucide-react";
import { type CSSProperties, type ReactNode, type Ref, useState } from "react";
import { IconButton } from "@/components/ui/icon-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { PROPERTY_LABEL_CLASS } from "./property-field";

export const PROPERTY_ICON_CLASS = "size-3.5 shrink-0 text-muted-foreground";

export function FieldInfoButton({ label, description }: { label: string; description: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={t`About ${label}`}
          onClick={(event) => {
            event.stopPropagation();
            setOpen((prev) => !prev);
          }}
          className="focus-ring inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground/70 transition-colors hover:text-foreground"
        >
          <Info aria-hidden className="size-3" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" align="start" className="max-w-64">
        {description}
      </TooltipContent>
    </Tooltip>
  );
}

export function PropertyCheckbox({
  id,
  checked,
  disabled,
  readOnly,
  ariaLabel,
  inputRef,
  onCheckedChange,
}: {
  id?: string;
  checked: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  ariaLabel: string;
  inputRef?: Ref<HTMLInputElement>;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
      <input
        ref={inputRef}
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

/**
 * Shared one-line property row for both ordinary documents and Agent/skill files.
 * Short fields render their control directly on the row with no expand toggle.
 * Multi-line values and lists pass `summary` + `onToggle` to keep a collapsed preview and expand in place.
 */
export function PropertyRow({
  icon,
  label,
  labelHtmlFor,
  labelDescription,
  labelSlot,
  summary,
  mutedSummary = false,
  fieldId,
  open = false,
  interactive = true,
  onToggle,
  trailingBadge,
  onRemove,
  removeLabel,
  removeDisabled = false,
  reserveRemoveSlot = false,
  footer,
  rowRef,
  indent = false,
  className,
  style,
  valueAriaLabel,
  valueButtonRef,
  dataExitDown,
  children,
}: {
  icon?: ReactNode;
  label?: ReactNode;
  labelHtmlFor?: string;
  labelDescription?: string;
  labelSlot?: ReactNode;
  summary?: ReactNode;
  mutedSummary?: boolean;
  fieldId: string;
  open?: boolean;
  interactive?: boolean;
  onToggle?: () => void;
  trailingBadge?: ReactNode;
  onRemove?: () => void;
  removeLabel?: string;
  removeDisabled?: boolean;
  reserveRemoveSlot?: boolean;
  footer?: ReactNode;
  rowRef?: Ref<HTMLDivElement>;
  indent?: boolean;
  className?: string;
  style?: CSSProperties;
  valueAriaLabel?: string;
  valueButtonRef?: Ref<HTMLButtonElement>;
  dataExitDown?: boolean;
  children: ReactNode;
}) {
  const expandable = Boolean(onToggle);
  const expanded = expandable && interactive && open;
  const hasTrailing = Boolean(trailingBadge || onRemove || reserveRemoveSlot);

  let labelElement: ReactNode;
  if (labelSlot) {
    labelElement = (
      <div className="flex min-h-6 items-center gap-1.5 max-md:min-h-9">{labelSlot}</div>
    );
  } else {
    const labelContent = (
      <>
        {icon}
        <span className="min-w-0 truncate">{label}</span>
      </>
    );
    const baseLabel =
      expandable && interactive ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className={cn(
            PROPERTY_LABEL_CLASS,
            "focus-ring flex min-h-6 min-w-0 cursor-pointer items-center gap-2 rounded-sm py-1 text-left transition-colors hover:text-foreground max-md:min-h-9",
          )}
        >
          {labelContent}
        </button>
      ) : labelHtmlFor && interactive ? (
        <label
          htmlFor={labelHtmlFor}
          className={cn(
            PROPERTY_LABEL_CLASS,
            "flex min-h-6 min-w-0 cursor-pointer items-center gap-2 py-1 max-md:min-h-9",
          )}
        >
          {labelContent}
        </label>
      ) : (
        <span
          className={cn(
            PROPERTY_LABEL_CLASS,
            "flex min-h-6 min-w-0 items-center gap-2 py-1 max-md:min-h-9",
          )}
        >
          {labelContent}
        </span>
      );

    const infoLabel = typeof label === "string" ? label : fieldId;
    labelElement = (
      <div className="flex min-h-6 items-center gap-1 max-md:min-h-9">
        {baseLabel}
        {labelDescription ? (
          <FieldInfoButton label={infoLabel} description={labelDescription} />
        ) : null}
      </div>
    );
  }

  return (
    <div
      ref={rowRef}
      data-definition-field={fieldId}
      data-property-row={fieldId}
      data-field-open={expanded || undefined}
      data-exit-down={dataExitDown ? "" : undefined}
      style={style}
      className={cn("rounded-sm", indent && "pl-3", className)}
    >
      <div
        data-definition-field-editor={expanded ? fieldId : undefined}
        className={cn(
          "grid w-full items-start gap-x-2 rounded-sm px-1.5 py-0.5 text-xs transition-colors @max-sm/frontmatter:gap-x-1.5",
          hasTrailing
            ? "grid-cols-[9rem_minmax(0,1fr)_auto] @max-sm/frontmatter:grid-cols-[5.75rem_minmax(0,1fr)_auto]"
            : "grid-cols-[9rem_minmax(0,1fr)] @max-sm/frontmatter:grid-cols-[5.75rem_minmax(0,1fr)]",
          expanded &&
            (hasTrailing
              ? "@max-sm/frontmatter:grid-cols-[minmax(0,1fr)_auto] @max-sm/frontmatter:gap-y-1"
              : "@max-sm/frontmatter:grid-cols-1 @max-sm/frontmatter:gap-y-1"),
          interactive && !expanded && "hover:bg-ink-fill/70",
        )}
      >
        <div
          className={cn(
            "min-w-0",
            expanded && "@max-sm/frontmatter:col-start-1 @max-sm/frontmatter:row-start-1",
          )}
        >
          {labelElement}
        </div>

        <div
          className={cn(
            "min-w-0",
            expanded &&
              (hasTrailing
                ? "@max-sm/frontmatter:col-span-2 @max-sm/frontmatter:row-start-2"
                : "@max-sm/frontmatter:col-span-1 @max-sm/frontmatter:row-start-2"),
          )}
        >
          {!expandable ? (
            <div className="flex min-h-6 min-w-0 items-center gap-2 max-md:min-h-9">{children}</div>
          ) : expanded ? (
            children
          ) : interactive ? (
            <button
              ref={valueButtonRef}
              type="button"
              data-property-trigger=""
              aria-expanded={false}
              aria-label={valueAriaLabel}
              onClick={onToggle}
              className={cn(
                "focus-ring block min-h-6 w-full cursor-pointer truncate rounded-md border border-transparent px-2 py-[3px] text-left leading-4 transition-colors max-md:min-h-9 coarse:min-h-9",
                mutedSummary ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {summary}
            </button>
          ) : (
            <div
              className={cn(
                "block min-h-6 w-full break-words rounded-md border border-transparent px-2 py-[3px] text-left leading-4 max-md:min-h-9",
                mutedSummary ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {summary}
            </div>
          )}
        </div>

        {hasTrailing ? (
          <div
            className={cn(
              "flex min-h-6 shrink-0 items-center gap-1.5 max-md:min-h-9",
              expanded && "@max-sm/frontmatter:col-start-2 @max-sm/frontmatter:row-start-1",
            )}
          >
            {trailingBadge}
            {onRemove ? (
              <IconButton
                label={removeLabel ?? t`Remove ${fieldId}`}
                dense
                disabled={removeDisabled}
                onClick={onRemove}
                className="shrink-0 text-muted-foreground/70 hover:bg-destructive-tint hover:text-destructive"
              >
                <Trash2 aria-hidden className="size-3.5" />
              </IconButton>
            ) : reserveRemoveSlot ? (
              <span aria-hidden className="size-(--control-dense) shrink-0" />
            ) : null}
          </div>
        ) : null}
      </div>
      {footer}
    </div>
  );
}
