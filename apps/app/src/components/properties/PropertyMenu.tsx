import { t } from "@lingui/core/macro";
import type { JsonValue } from "@meridian/contracts/threads";
import { Check, ClipboardPaste, Copy, Scissors, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  useMenuActionDispatch,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import {
  convertPropertyValue,
  inferPropertyKind,
  type PickableKind,
  type PropertyKind,
} from "@/core/properties/property-kind";
import { PROPERTY_KIND_ICONS, propertyIcon } from "./PropertyKindIcon";

const KIND_ORDER: readonly PickableKind[] = [
  "text",
  "list",
  "number",
  "boolean",
  "date",
  "datetime",
];

function kindLabel(kind: PickableKind): string {
  switch (kind) {
    case "text":
      return t`Text`;
    case "list":
      return t`List`;
    case "number":
      return t`Number`;
    case "boolean":
      return t`Checkbox`;
    case "date":
      return t`Date`;
    case "datetime":
      return t`Date & time`;
  }
}

export function PropertyMenu({
  fieldKey,
  value,
  kind,
  held,
  onPickKind,
  onCut,
  onCopy,
  onPaste,
  onRemove,
}: {
  fieldKey: string;
  value: JsonValue;
  kind: PropertyKind;
  held: boolean;
  onPickKind: (kind: PickableKind) => void;
  onCut: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onRemove: () => void;
}) {
  const { dispatch, onCloseAutoFocus } = useMenuActionDispatch();
  const [open, setOpen] = useState(false);
  const Icon = propertyIcon(kind, fieldKey);
  const availableKinds = KIND_ORDER.filter(
    (option) =>
      option === kind || inferPropertyKind(convertPropertyValue(value, option)) === option,
  );
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <IconButton
          label={t`Options for ${fieldKey}`}
          dense
          className="shrink-0 text-muted-foreground"
          onContextMenu={(event) => {
            event.preventDefault();
            setOpen(true);
          }}
        >
          <Icon aria-hidden className="size-3.5" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" onCloseAutoFocus={onCloseAutoFocus}>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger disabled={held || kind === "complex"}>
            <Icon aria-hidden className="size-3.5 text-muted-foreground" />
            {t`Property type`}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              value={kind}
              onValueChange={(next) => {
                if (next !== kind) dispatch(() => onPickKind(next as PickableKind));
              }}
            >
              {availableKinds.map((option) => {
                const OptionIcon = PROPERTY_KIND_ICONS[option];
                return (
                  <DropdownMenuRadioItem key={option} value={option}>
                    <OptionIcon aria-hidden className="size-3.5 text-muted-foreground" />
                    {kindLabel(option)}
                    {option === kind ? <Check aria-hidden className="ml-auto size-3.5" /> : null}
                  </DropdownMenuRadioItem>
                );
              })}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={held} onSelect={() => dispatch(onCut)}>
          <Scissors aria-hidden className="size-3.5 text-muted-foreground" />
          {t`Cut`}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => dispatch(onCopy)}>
          <Copy aria-hidden className="size-3.5 text-muted-foreground" />
          {t`Copy`}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={held} onSelect={() => dispatch(onPaste)}>
          <ClipboardPaste aria-hidden className="size-3.5 text-muted-foreground" />
          {t`Paste`}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={held} variant="destructive" onSelect={() => dispatch(onRemove)}>
          <Trash2 aria-hidden className="size-3.5" />
          {t`Remove`}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
