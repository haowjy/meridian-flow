import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { AlignLeft, type LucideIcon, Plus } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ADD_PROPERTY_CLASS } from "@/components/properties/property-field";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { ResponsivePicker } from "@/components/ui/responsive-menu";
import { cn } from "@/lib/utils";
import { PROPERTY_ICON_CLASS } from "./DefinitionRow";

export interface AddFieldOption {
  id: string;
  label: ReactNode;
  icon?: LucideIcon;
  searchText?: string;
  summary?: string;
  onSelect: () => void;
}

function matchesQuery(item: AddFieldOption, query: string): boolean {
  if (!query) return true;
  const hay = `${item.id} ${item.searchText ?? ""} ${item.summary ?? ""}`.toLowerCase();
  return hay.includes(query);
}

export function AddFieldControl({
  primaryOptions,
  ignoredOptions,
  editable,
  held,
  canAddCustomKey,
  onAddCustomKey,
}: {
  primaryOptions: readonly AddFieldOption[];
  ignoredOptions: readonly AddFieldOption[];
  editable: boolean;
  held: boolean;
  canAddCustomKey: (key: string) => boolean;
  onAddCustomKey: (key: string) => boolean;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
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
  const filteredIgnored = useMemo(
    () => ignoredOptions.filter((item) => matchesQuery(item, normalized)),
    [ignoredOptions, normalized],
  );

  if (!editable) return null;

  const exactOption = [...primaryOptions, ...ignoredOptions].find(
    (item) => item.id.toLowerCase() === normalized || item.searchText?.toLowerCase() === normalized,
  );
  const canCreateCustom = Boolean(trimmed) && !exactOption && canAddCustomKey(trimmed);
  const isDuplicateCustom = Boolean(trimmed) && !exactOption && !canAddCustomKey(trimmed);

  const selectOption = (item: AddFieldOption) => {
    setPickerOpen(false);
    setQuery("");
    item.onSelect();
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
        title={t`Add property`}
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        contentClassName="w-80"
        trigger={
          <button
            type="button"
            disabled={held}
            data-definition-add-field=""
            className={cn(ADD_PROPERTY_CLASS, "px-1.5")}
          >
            <Plus aria-hidden className="size-3.5" />
            <span>
              <Trans>Add property</Trans>
            </span>
          </button>
        }
      >
        <div className="flex flex-col">
          <div className="mb-1.5 flex items-center gap-1.5 px-1 pt-0.5">
            <span className="grid size-7 shrink-0 place-items-center rounded-md border border-border-subtle bg-ink-fill/50">
              <AlignLeft aria-hidden className={PROPERTY_ICON_CLASS} />
            </span>
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t`Property name`}
              aria-label={t`Property name`}
              readOnly={held}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (exactOption) {
                    selectOption(exactOption);
                    return;
                  }
                  const allFiltered = [...filteredPrimary, ...filteredIgnored];
                  if (allFiltered.length === 1 && !trimmed.includes(" ")) {
                    selectOption(allFiltered[0]);
                    return;
                  }
                  commitCustom();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setPickerOpen(false);
                }
              }}
              className="focus-ring h-7 min-w-0 flex-1 rounded-md border border-border-subtle bg-ink-fill/60 px-2 text-xs text-foreground placeholder:text-muted-foreground transition-colors focus:border-focus max-md:h-9"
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
                  onOpen={() => selectOption(item)}
                />
              </li>
            ))}

            {filteredIgnored.length > 0 ? (
              <>
                {filteredPrimary.length > 0 ? (
                  <li aria-hidden className="my-1 h-px bg-border-subtle" />
                ) : null}
                <li
                  role="presentation"
                  className="px-2 py-1 text-[0.6875rem] font-medium text-muted-foreground"
                >
                  <Trans>Not used by Flow</Trans>
                </li>
                {filteredIgnored.map((item) => (
                  <li key={item.id}>
                    <ListRow
                      density="menu"
                      dimmed
                      icon={item.icon}
                      title={item.label}
                      detail={item.summary}
                      onOpen={() => selectOption(item)}
                    />
                  </li>
                ))}
              </>
            ) : null}

            {canCreateCustom ? (
              <>
                {filteredPrimary.length > 0 || filteredIgnored.length > 0 ? (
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
            ) : isDuplicateCustom &&
              filteredPrimary.length === 0 &&
              filteredIgnored.length === 0 ? (
              <ListLine density="menu" status>
                <span className="text-warning-ink">
                  <Trans>Already used</Trans>
                </span>
              </ListLine>
            ) : null}
          </ul>
        </div>
      </ResponsivePicker>
    </div>
  );
}
