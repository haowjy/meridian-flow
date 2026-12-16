import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Plus } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { ADD_PROPERTY_CLASS, PROPERTY_FIELD_CLASS } from "@/components/properties/property-field";
import { ListRow } from "@/components/ui/list-row";
import { ResponsivePicker } from "@/components/ui/responsive-menu";
import { cn } from "@/lib/utils";

export interface AddFieldOption {
  id: string;
  label: ReactNode;
  summary?: string;
  onSelect: () => void;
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
  const [addingCustom, setAddingCustom] = useState(false);
  const [customKey, setCustomKey] = useState("");
  const customInputRef = useRef<HTMLInputElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);

  if (!editable) return null;

  const trimmedCustomKey = customKey.trim();
  const isDuplicateCustomKey = Boolean(trimmedCustomKey) && !canAddCustomKey(trimmedCustomKey);

  const cancelCustom = (restoreFocus: boolean) => {
    setAddingCustom(false);
    setCustomKey("");
    if (restoreFocus) {
      requestAnimationFrame(() => addButtonRef.current?.focus());
    }
  };

  const commitCustomKey = () => {
    if (!trimmedCustomKey || isDuplicateCustomKey) return;
    if (onAddCustomKey(trimmedCustomKey)) {
      setAddingCustom(false);
      setCustomKey("");
    }
  };

  if (addingCustom) {
    return (
      <div className="flex w-full items-center gap-3 rounded-sm px-2 py-0.5 text-xs @max-sm/frontmatter:flex-col @max-sm/frontmatter:items-stretch @max-sm/frontmatter:gap-1">
        <input
          ref={customInputRef}
          type="text"
          value={customKey}
          onChange={(event) => setCustomKey(event.target.value)}
          placeholder={t`Field name`}
          aria-label={t`New field name`}
          aria-invalid={isDuplicateCustomKey || undefined}
          readOnly={held}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitCustomKey();
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              cancelCustom(true);
            }
          }}
          onBlur={() => {
            if (!trimmedCustomKey || isDuplicateCustomKey) cancelCustom(false);
            else commitCustomKey();
          }}
          className={cn(
            PROPERTY_FIELD_CLASS,
            "w-28 shrink-0 border-border-subtle bg-ink-fill px-2 py-1 font-mono text-xs leading-4 text-foreground max-md:min-h-10 @max-sm/frontmatter:w-full",
          )}
        />
        {isDuplicateCustomKey ? (
          <span role="status" className="px-2 text-xs text-warning-ink">
            <Trans>Already used</Trans>
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div className="mt-0.5 flex items-center px-1">
      <ResponsivePicker
        title={t`Add field`}
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        contentClassName="w-80"
        trigger={
          <button
            ref={addButtonRef}
            type="button"
            disabled={held}
            data-definition-add-field=""
            className={ADD_PROPERTY_CLASS}
          >
            <Plus aria-hidden className="size-3.5" />
            <span>
              <Trans>Add property</Trans>
            </span>
          </button>
        }
      >
        <ul className="flex flex-col">
          {primaryOptions.map((item) => (
            <li key={item.id}>
              <ListRow
                density="menu"
                title={item.label}
                detail={item.summary}
                onOpen={() => {
                  setPickerOpen(false);
                  item.onSelect();
                }}
              />
            </li>
          ))}

          {ignoredOptions.length > 0 ? (
            <>
              <li aria-hidden className="my-1 h-px bg-border-subtle" />
              <li
                role="presentation"
                className="px-2 py-1 text-[0.6875rem] font-medium text-muted-foreground"
              >
                <Trans>Not used by Flow</Trans>
              </li>
              {ignoredOptions.map((item) => (
                <li key={item.id}>
                  <ListRow
                    density="menu"
                    dimmed
                    title={item.label}
                    detail={item.summary}
                    onOpen={() => {
                      setPickerOpen(false);
                      item.onSelect();
                    }}
                  />
                </li>
              ))}
            </>
          ) : null}

          {primaryOptions.length > 0 || ignoredOptions.length > 0 ? (
            <li aria-hidden className="my-1 h-px bg-border-subtle" />
          ) : null}
          <li>
            <ListRow
              density="menu"
              title={t`Custom field…`}
              onOpen={() => {
                setPickerOpen(false);
                setAddingCustom(true);
                requestAnimationFrame(() => customInputRef.current?.focus());
              }}
            />
          </li>
        </ul>
      </ResponsivePicker>
    </div>
  );
}
