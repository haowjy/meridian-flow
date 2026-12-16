import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { AlignLeft, type LucideIcon, Plus } from "lucide-react";
import { type ReactNode, type Ref, useEffect, useMemo, useRef, useState } from "react";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { ResponsivePicker } from "@/components/ui/responsive-menu";
import { cn } from "@/lib/utils";
import { PROPERTY_ICON_CLASS } from "./PropertyRow";
import { ADD_PROPERTY_CLASS } from "./property-field";

export interface AddPropertyOption {
  id: string;
  label: ReactNode;
  icon?: LucideIcon;
  searchText?: string;
  summary?: string;
  dimmed?: boolean;
  active?: boolean;
  onSelect: (query: string) => void;
}

function matchesQuery(item: AddPropertyOption, query: string): boolean {
  if (!query) return true;
  const hay = `${item.id} ${item.searchText ?? ""} ${item.summary ?? ""}`.toLowerCase();
  return hay.includes(query);
}

/**
 * Unified Notion-style searchable `Add property` menu used by both ordinary documents
 * and Agent/skill files.
 */
export function AddPropertyMenu({
  primaryOptions,
  secondarySectionLabel,
  secondaryOptions = [],
  filterSecondary = true,
  leadingIcon: LeadingIcon = AlignLeft,
  addLabel,
  editable,
  held,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  triggerRef,
  dataExitDown,
  dataDefinitionAddField,
  canAddCustomKey,
  onAddCustomKey,
}: {
  primaryOptions: readonly AddPropertyOption[];
  secondarySectionLabel?: ReactNode;
  secondaryOptions?: readonly AddPropertyOption[];
  filterSecondary?: boolean;
  leadingIcon?: LucideIcon;
  addLabel?: string;
  editable: boolean;
  held: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  triggerRef?: Ref<HTMLButtonElement>;
  dataExitDown?: boolean;
  dataDefinitionAddField?: boolean;
  canAddCustomKey: (key: string) => boolean;
  onAddCustomKey: (key: string) => boolean;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const pickerOpen = controlledOpen ?? internalOpen;
  const setPickerOpen = controlledOnOpenChange ?? setInternalOpen;
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!pickerOpen) {
      setQuery("");
      return;
    }
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [pickerOpen]);

  const trimmed = query.trim();
  const normalized = trimmed.toLowerCase();

  const filteredPrimary = useMemo(
    () => primaryOptions.filter((item) => matchesQuery(item, normalized)),
    [normalized, primaryOptions],
  );
  const filteredSecondary = useMemo(
    () =>
      filterSecondary
        ? secondaryOptions.filter((item) => matchesQuery(item, normalized))
        : secondaryOptions,
    [filterSecondary, normalized, secondaryOptions],
  );

  if (!editable) return null;

  const searchableOptions = filterSecondary
    ? [...primaryOptions, ...secondaryOptions]
    : [...primaryOptions];
  const exactOption = searchableOptions.find(
    (item) => item.id.toLowerCase() === normalized || item.searchText?.toLowerCase() === normalized,
  );
  const canCreateCustom = Boolean(trimmed) && !exactOption && canAddCustomKey(trimmed);
  const isDuplicateCustom = Boolean(trimmed) && !exactOption && !canAddCustomKey(trimmed);

  const selectOption = (item: AddPropertyOption) => {
    item.onSelect(trimmed);
    if (filterSecondary || trimmed || item.active === undefined) {
      setPickerOpen(false);
      setQuery("");
    } else {
      inputRef.current?.focus();
    }
  };

  const commitCustom = () => {
    if (!canCreateCustom) return;
    if (onAddCustomKey(trimmed)) {
      setPickerOpen(false);
      setQuery("");
    }
  };

  return (
    <div className="mt-0.5 flex items-center">
      <ResponsivePicker
        title={addLabel ?? t`Add property`}
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        contentClassName="w-80"
        trigger={
          <button
            ref={triggerRef}
            type="button"
            disabled={held}
            data-exit-down={dataExitDown ? "" : undefined}
            data-definition-add-field={dataDefinitionAddField ? "" : undefined}
            className={cn(ADD_PROPERTY_CLASS, "px-1.5")}
          >
            <Plus aria-hidden className="size-3.5" />
            <span>{addLabel ?? t`Add property`}</span>
          </button>
        }
      >
        <div className="flex flex-col">
          <div className="mb-1.5 flex items-center gap-1.5 px-1 pt-0.5">
            <span className="grid size-7 shrink-0 place-items-center rounded-md border border-border-subtle bg-ink-fill/50">
              <LeadingIcon aria-hidden className={PROPERTY_ICON_CLASS} />
            </span>
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t`Property name`}
              aria-label={t`Property name`}
              aria-invalid={isDuplicateCustom || undefined}
              readOnly={held}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (exactOption) {
                    selectOption(exactOption);
                    return;
                  }
                  if (filterSecondary) {
                    const allFiltered = [...filteredPrimary, ...filteredSecondary];
                    if (allFiltered.length === 1 && !trimmed.includes(" ")) {
                      selectOption(allFiltered[0]);
                      return;
                    }
                  }
                  commitCustom();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setPickerOpen(false);
                }
              }}
              className="focus-ring h-7 min-w-0 flex-1 rounded-md border border-border-subtle bg-ink-fill/60 px-2 text-xs text-foreground placeholder:text-muted-foreground transition-colors focus:border-focus aria-invalid:border-warning-ink max-md:h-9"
            />
          </div>

          <ul className="flex max-h-72 flex-col overflow-y-auto">
            {filteredPrimary.map((item) => (
              <li key={item.id}>
                <ListRow
                  density="menu"
                  icon={item.icon}
                  title={item.label}
                  detail={item.summary}
                  dimmed={item.dimmed}
                  current={item.active}
                  onOpen={() => selectOption(item)}
                />
              </li>
            ))}

            {canCreateCustom && !filterSecondary ? (
              <>
                {filteredPrimary.length > 0 ? (
                  <li aria-hidden className="my-1 h-px bg-border-subtle" />
                ) : null}
                <li>
                  <ListRow
                    density="menu"
                    icon={Plus}
                    title={t`Add "${trimmed}"`}
                    onOpen={commitCustom}
                  />
                </li>
              </>
            ) : null}

            {isDuplicateCustom ? (
              <ListLine density="menu" status>
                <span className="text-warning-ink">
                  <Trans>Already used</Trans>
                </span>
              </ListLine>
            ) : null}

            {filteredSecondary.length > 0 ? (
              <>
                {filteredPrimary.length > 0 || (canCreateCustom && !filterSecondary) ? (
                  <li aria-hidden className="my-1 h-px bg-border-subtle" />
                ) : null}
                {secondarySectionLabel ? (
                  <li
                    role="presentation"
                    className="px-2 py-1 text-[0.6875rem] font-medium text-muted-foreground"
                  >
                    {secondarySectionLabel}
                  </li>
                ) : null}
                {filteredSecondary.map((item) => (
                  <li key={item.id}>
                    <ListRow
                      density="menu"
                      icon={item.icon}
                      title={item.label}
                      detail={item.summary}
                      dimmed={item.dimmed}
                      current={item.active}
                      onOpen={() => selectOption(item)}
                    />
                  </li>
                ))}
              </>
            ) : null}

            {canCreateCustom && filterSecondary ? (
              <>
                {filteredPrimary.length > 0 || filteredSecondary.length > 0 ? (
                  <li aria-hidden className="my-1 h-px bg-border-subtle" />
                ) : null}
                <li>
                  <ListRow
                    density="menu"
                    icon={Plus}
                    title={t`Add "${trimmed}"`}
                    onOpen={commitCustom}
                  />
                </li>
              </>
            ) : null}
          </ul>
        </div>
      </ResponsivePicker>
    </div>
  );
}
