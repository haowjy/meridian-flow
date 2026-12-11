import { t } from "@lingui/core/macro";
import { Slot } from "radix-ui";
import { type ReactElement, type ReactNode, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  useMenuActionDispatch,
} from "@/components/ui/dropdown-menu";
import { ListRow } from "@/components/ui/list-row";
import { PhoneSheet } from "@/components/ui/phone-shell";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { usePhoneSheet } from "@/hooks/use-phone-shell";
import { cn } from "@/lib/utils";

export type ActionMenuItem = {
  id: string;
  label: ReactNode;
  detail?: ReactNode;
  tone?: "default" | "destructive";
  separatorBefore?: boolean;
  onSelect: () => void;
};

export function ResponsiveActionMenu({
  title,
  trigger,
  items,
  disabled = false,
  align = "end",
}: {
  title: string;
  trigger: ReactElement;
  items: readonly ActionMenuItem[];
  disabled?: boolean;
  align?: "start" | "center" | "end";
}) {
  const phoneSheet = usePhoneSheet();
  const [open, setOpen] = useState(false);
  const { dispatch, onCloseAutoFocus } = useMenuActionDispatch();

  if (disabled || items.length === 0) return trigger;

  if (phoneSheet) {
    return (
      <>
        <Slot.Root
          onClick={(event) => {
            event.stopPropagation();
            setOpen(true);
          }}
        >
          {trigger}
        </Slot.Root>
        <PhoneSheet
          open={open}
          onOpenChange={setOpen}
          title={title}
          description={title}
          closeLabel={t`Close`}
        >
          <ul className="app-scroll flex flex-col gap-0.5 px-2 pb-4 pt-1">
            {items.map((item) => (
              <li key={item.id}>
                {item.separatorBefore ? (
                  <div aria-hidden className="my-1 h-px bg-border-subtle" />
                ) : null}
                <ListRow
                  density="menu"
                  title={
                    <span className={cn(item.tone === "destructive" && "text-destructive")}>
                      {item.label}
                    </span>
                  }
                  detail={item.detail}
                  onOpen={() => {
                    setOpen(false);
                    item.onSelect();
                  }}
                />
              </li>
            ))}
          </ul>
        </PhoneSheet>
      </>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        className="min-w-52 max-w-72"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DropdownMenuLabel className="truncate font-normal text-muted-foreground">
          {title}
        </DropdownMenuLabel>
        {items.map((item) => (
          <div key={item.id} className="contents">
            {item.separatorBefore ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              variant={item.tone === "destructive" ? "destructive" : "default"}
              onSelect={() => dispatch(item.onSelect)}
              className="flex flex-col items-start gap-0.5"
            >
              <span>{item.label}</span>
              {item.detail ? (
                <span className="text-xs leading-4 text-muted-foreground">{item.detail}</span>
              ) : null}
            </DropdownMenuItem>
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ResponsivePicker({
  title,
  trigger,
  open,
  onOpenChange,
  children,
  align = "start",
  contentClassName,
}: {
  title: string;
  trigger: ReactElement;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
  align?: "start" | "center" | "end";
  contentClassName?: string;
}) {
  const phoneSheet = usePhoneSheet();

  if (phoneSheet) {
    return (
      <>
        <Slot.Root
          onClick={(event) => {
            event.stopPropagation();
            onOpenChange(true);
          }}
        >
          {trigger}
        </Slot.Root>
        <PhoneSheet
          open={open}
          onOpenChange={onOpenChange}
          title={title}
          description={title}
          closeLabel={t`Close`}
        >
          <div className="app-scroll flex min-h-0 flex-1 flex-col px-2 pb-4 pt-1">{children}</div>
        </PhoneSheet>
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align={align}
        className={cn("flex max-h-80 w-72 flex-col overflow-hidden p-1.5", contentClassName)}
      >
        <p className="px-2 py-1 text-xs font-medium text-muted-foreground">{title}</p>
        <div className="app-scroll flex min-h-0 flex-1 flex-col">{children}</div>
      </PopoverContent>
    </Popover>
  );
}
