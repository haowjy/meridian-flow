import { ChevronRightIcon } from "lucide-react";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import type * as React from "react";
import { useCallback, useRef } from "react";

import { cn } from "@/lib/utils";
import {
  dropdownCheckedRowClass,
  dropdownGroupLabelClass,
  dropdownMenuContentClass,
  dropdownMenuItemClass,
  dropdownMenuSeparatorClass,
  dropdownPageClass,
  dropdownRowVariants,
} from "./dropdown-presentation";
import { withRowNote } from "./marks";
import { usePortalContainer } from "./portal-container";

type Noted = { note?: React.ReactNode };

function DropdownMenu({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) {
  return <DropdownMenuPrimitive.Root data-slot="dropdown-menu" {...props} />;
}

function DropdownMenuPortal({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>) {
  return (
    <DropdownMenuPrimitive.Portal
      container={usePortalContainer()}
      data-slot="dropdown-menu-portal"
      {...props}
    />
  );
}

function DropdownMenuTrigger({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  return <DropdownMenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

function DropdownMenuContent({
  className,
  sideOffset = 4,
  onPointerUpCapture,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  return (
    <DropdownMenuPrimitive.Portal container={usePortalContainer()}>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        onPointerUpCapture={(event) => {
          onPointerUpCapture?.(event);
          if (event.button !== 0) event.preventDefault();
        }}
        className={cn(
          dropdownPageClass,
          dropdownMenuContentClass,
          "origin-(--radix-dropdown-menu-content-transform-origin) [--radix-menu-content-available-height:var(--radix-dropdown-menu-content-available-height)]",
          className,
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  );
}

function DropdownMenuGroup({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
  return <DropdownMenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />;
}

function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  selected = false,
  chevron = false,
  note,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> &
  Noted & {
    inset?: boolean;
    variant?: "default" | "destructive";
    selected?: boolean;
    chevron?: boolean;
  }) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      aria-current={selected || undefined}
      className={cn(dropdownRowVariants({ selected }), dropdownMenuItemClass, className)}
      {...props}
    >
      {withRowNote(
        children,
        note,
        chevron ? <ChevronRightIcon aria-hidden className="size-4" /> : undefined,
      )}
    </DropdownMenuPrimitive.Item>
  );
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  note,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem> & Noted) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={cn(
        dropdownRowVariants({ selected: checked === true }),
        dropdownMenuItemClass,
        dropdownCheckedRowClass,
        className,
      )}
      checked={checked}
      {...props}
    >
      {withRowNote(children, note)}
    </DropdownMenuPrimitive.CheckboxItem>
  );
}

function DropdownMenuRadioGroup({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
  return <DropdownMenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />;
}

function DropdownMenuRadioItem({
  className,
  note,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem> & Noted) {
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn(
        dropdownRowVariants(),
        dropdownMenuItemClass,
        dropdownCheckedRowClass,
        className,
      )}
      {...props}
    >
      {withRowNote(children, note)}
    </DropdownMenuPrimitive.RadioItem>
  );
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {
  inset?: boolean;
}) {
  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(dropdownGroupLabelClass, "data-[inset]:pl-8", className)}
      {...props}
    />
  );
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn(dropdownMenuSeparatorClass, className)}
      {...props}
    />
  );
}

function DropdownMenuSub({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
  return <DropdownMenuPrimitive.Sub data-slot="dropdown-menu-sub" {...props} />;
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {
  inset?: boolean;
}) {
  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        dropdownRowVariants(),
        dropdownMenuItemClass,
        "data-[state=open]:bg-ink-fill-strong",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto size-4" />
    </DropdownMenuPrimitive.SubTrigger>
  );
}

function DropdownMenuSubContent({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  return (
    <DropdownMenuPrimitive.SubContent
      data-slot="dropdown-menu-sub-content"
      className={cn(
        dropdownPageClass,
        dropdownMenuContentClass,
        "origin-(--radix-dropdown-menu-content-transform-origin) [--radix-menu-content-available-height:var(--radix-dropdown-menu-content-available-height)]",
        className,
      )}
      {...props}
    />
  );
}

function useMenuActionDispatch() {
  const pending = useRef<(() => void) | null>(null);
  const dispatch = useCallback((action: () => void) => {
    pending.current = action;
  }, []);
  const onCloseAutoFocus = useCallback(() => {
    const action = pending.current;
    if (!action) return;
    pending.current = null;
    // Radix focuses the trigger after onCloseAutoFocus in the same dispatch; defer the action to a microtask
    queueMicrotask(action);
  }, []);
  return { dispatch, onCloseAutoFocus };
}

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  useMenuActionDispatch,
};
