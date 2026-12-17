import { Check } from "lucide-react";
import type { CSSProperties, ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";

export const PROPERTY_ICON_CLASS = "size-3.5 shrink-0 text-muted-foreground";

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
 * Shared Notion-style two-column property row for both ordinary documents and Agent/skill files.
 * When `labelSlot` is provided (ordinary documents with editable key + type menu), only the value
 * cell acts as the open trigger; otherwise the entire closed row toggles open.
 */
export function PropertyFieldRow({
  icon,
  label,
  labelSlot,
  summary,
  mutedSummary = false,
  fieldId,
  open,
  interactive = true,
  onToggle,
  statusMark,
  trailingBadge,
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
  labelSlot?: ReactNode;
  summary: ReactNode;
  mutedSummary?: boolean;
  fieldId: string;
  open: boolean;
  interactive?: boolean;
  onToggle: () => void;
  statusMark?: ReactNode;
  trailingBadge?: ReactNode;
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
  const expanded = interactive && open;
  if (labelSlot) {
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
            "flex w-full items-start gap-2 rounded-sm px-1.5 py-0.5 text-xs transition-colors",
            interactive && !expanded && "hover:bg-ink-fill/70",
            expanded &&
              "@max-sm/frontmatter:flex-col @max-sm/frontmatter:items-stretch @max-sm/frontmatter:gap-1",
          )}
        >
          <div className="flex w-36 shrink-0 items-center gap-1.5 py-0.5 @max-sm/frontmatter:w-28">
            {labelSlot}
          </div>
          <div className="min-w-0 flex-1">
            {expanded ? (
              <>
                {children}
                {statusMark ? <div className="mt-1 px-2">{statusMark}</div> : null}
                {footer}
              </>
            ) : interactive ? (
              <button
                ref={valueButtonRef}
                type="button"
                aria-expanded={false}
                aria-label={valueAriaLabel}
                onClick={onToggle}
                className={cn(
                  "focus-ring block w-full cursor-pointer truncate rounded-md border border-transparent px-2 py-1 text-left leading-4 transition-colors max-md:min-h-10 coarse:min-h-10",
                  mutedSummary ? "text-muted-foreground" : "text-foreground",
                )}
              >
                {summary}
              </button>
            ) : (
              <div
                className={cn(
                  "block w-full break-words rounded-md border border-transparent px-2 py-1 text-left leading-4",
                  mutedSummary ? "text-muted-foreground" : "text-foreground",
                )}
              >
                {summary}
              </div>
            )}
          </div>
          {!expanded ? statusMark : null}
          {!expanded ? trailingBadge : null}
        </div>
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
      {expanded ? (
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
            {footer}
          </div>
        </div>
      ) : interactive ? (
        <button
          ref={valueButtonRef}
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
              "min-w-0 flex-1 truncate rounded-md border border-transparent px-2 py-1 leading-4",
              mutedSummary ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {summary}
          </span>
          {statusMark}
          {trailingBadge}
        </button>
      ) : (
        <div className="flex w-full items-start gap-2 rounded-sm px-1.5 py-0.5 text-left text-xs">
          <span className="flex w-36 shrink-0 items-center gap-2 py-1 leading-4 text-muted-foreground @max-sm/frontmatter:w-28">
            {icon}
            <span className="min-w-0 truncate">{label}</span>
          </span>
          <span
            className={cn(
              "min-w-0 flex-1 break-words rounded-md border border-transparent px-2 py-1 leading-4",
              mutedSummary ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {summary}
          </span>
          {statusMark}
          {trailingBadge}
        </div>
      )}
    </div>
  );
}

/**
 * Direct two-column property row with no open/closed editor state (used for checkboxes and read-only values).
 */
export function PropertyInlineRow({
  icon,
  label,
  labelHtmlFor,
  labelSlot,
  fieldId,
  interactive = true,
  statusMark,
  trailing,
  footer,
  rowRef,
  indent = false,
  className,
  style,
  dataExitDown,
  children,
}: {
  icon?: ReactNode;
  label?: ReactNode;
  labelHtmlFor?: string;
  labelSlot?: ReactNode;
  fieldId: string;
  interactive?: boolean;
  statusMark?: ReactNode;
  trailing?: ReactNode;
  footer?: ReactNode;
  rowRef?: Ref<HTMLDivElement>;
  indent?: boolean;
  className?: string;
  style?: CSSProperties;
  dataExitDown?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      ref={rowRef}
      data-definition-field={fieldId}
      data-property-row={fieldId}
      data-exit-down={dataExitDown ? "" : undefined}
      style={style}
      className={cn("group rounded-sm", indent && "pl-3", className)}
    >
      <div
        className={cn(
          "flex w-full items-center gap-2 rounded-sm px-1.5 py-0.5 text-xs transition-colors max-md:min-h-10 coarse:min-h-10",
          interactive && "hover:bg-ink-fill/70",
        )}
      >
        {labelSlot ? (
          <div className="flex w-36 shrink-0 items-center gap-1.5 py-0.5 @max-sm/frontmatter:w-28">
            {labelSlot}
          </div>
        ) : labelHtmlFor && interactive ? (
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
      {footer}
    </div>
  );
}
