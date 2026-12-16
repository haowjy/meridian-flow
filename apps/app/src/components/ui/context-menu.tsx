import { ChevronRight } from "lucide-react";
import { ContextMenu as Primitive } from "radix-ui";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  dropdownGroupLabelClass,
  dropdownMenuContentClass,
  dropdownMenuItemClass,
  dropdownMenuSeparatorClass,
  dropdownPageClass,
  dropdownRowVariants,
} from "./dropdown-presentation";
import { withRowNote } from "./marks";
import { usePortalContainer } from "./portal-container";

export const ContextMenu = Primitive.Root;
export const ContextMenuSub = Primitive.Sub;

export function ContextMenuTrigger({
  onKeyDown,
  ...props
}: ComponentProps<typeof Primitive.Trigger>) {
  return (
    <Primitive.Trigger
      {...props}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          event.currentTarget.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: rect.left,
              clientY: rect.bottom,
            }),
          );
        }
      }}
    />
  );
}

export function ContextMenuContent({
  className,
  onPointerUpCapture,
  ...props
}: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal container={usePortalContainer()}>
      <Primitive.Content
        {...props}
        onPointerUpCapture={(event) => {
          onPointerUpCapture?.(event);
          // Prevent the right-click release's pointerup or Radix selects the menu's first row
          if (event.button !== 0) event.preventDefault();
        }}
        className={cn(
          dropdownPageClass,
          dropdownMenuContentClass,
          "origin-(--radix-context-menu-content-transform-origin) [--radix-menu-content-available-height:var(--radix-context-menu-content-available-height)]",
          className,
        )}
      />
    </Primitive.Portal>
  );
}

export function ContextMenuItem({
  className,
  variant = "default",
  selected = false,
  note,
  children,
  ...props
}: ComponentProps<typeof Primitive.Item> & {
  variant?: "default" | "destructive";
  selected?: boolean;
  note?: ReactNode;
}) {
  return (
    <Primitive.Item
      data-variant={variant}
      aria-current={selected || undefined}
      {...props}
      className={cn(dropdownRowVariants({ selected }), dropdownMenuItemClass, className)}
    >
      {withRowNote(children, note)}
    </Primitive.Item>
  );
}

export function ContextMenuLabel({ className, ...props }: ComponentProps<typeof Primitive.Label>) {
  return <Primitive.Label {...props} className={cn(dropdownGroupLabelClass, className)} />;
}

export function ContextMenuSeparator(props: ComponentProps<typeof Primitive.Separator>) {
  return <Primitive.Separator {...props} className={dropdownMenuSeparatorClass} />;
}

export function ContextMenuSubTrigger({
  children,
  ...props
}: ComponentProps<typeof Primitive.SubTrigger>) {
  return (
    <Primitive.SubTrigger
      {...props}
      className={cn(
        dropdownRowVariants(),
        dropdownMenuItemClass,
        "data-[state=open]:bg-ink-fill-strong",
      )}
    >
      {children}
      <ChevronRight aria-hidden className="ml-auto size-4" />
    </Primitive.SubTrigger>
  );
}

export function ContextMenuSubContent(props: ComponentProps<typeof Primitive.SubContent>) {
  return (
    <Primitive.Portal container={usePortalContainer()}>
      <Primitive.SubContent
        {...props}
        className={cn(
          dropdownPageClass,
          dropdownMenuContentClass,
          "origin-(--radix-context-menu-content-transform-origin)",
        )}
      />
    </Primitive.Portal>
  );
}
