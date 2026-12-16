import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Plus } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { PROPERTY_FIELD_CLASS } from "@/components/properties/property-field";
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

  if (!editable) return null;

  const commitCustomKey = () => {
    const trimmed = customKey.trim();
    if (!trimmed || !canAddCustomKey(trimmed)) return;
    if (onAddCustomKey(trimmed)) {
      setAddingCustom(false);
      setCustomKey("");
    }
  };

  if (addingCustom) {
    return (
      <div className="flex items-center gap-1.5 px-2 py-1">
        <input
          ref={customInputRef}
          type="text"
          value={customKey}
          onChange={(event) => setCustomKey(event.target.value)}
          placeholder={t`Field name`}
          aria-label={t`New field name`}
          readOnly={held}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitCustomKey();
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setAddingCustom(false);
              setCustomKey("");
            }
          }}
          onBlur={() => {
            if (!customKey.trim()) setAddingCustom(false);
            else commitCustomKey();
          }}
          className={cn(
            PROPERTY_FIELD_CLASS,
            "min-h-7 max-w-48 border-border-subtle bg-background py-1 font-mono text-xs text-foreground max-md:min-h-10",
          )}
        />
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
            type="button"
            disabled={held}
            data-definition-add-field=""
            className="focus-ring inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-10 max-md:px-2.5 coarse:min-h-10 coarse:px-2.5"
          >
            <Plus aria-hidden className="size-3" />
            <span>
              <Trans>Add</Trans>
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
