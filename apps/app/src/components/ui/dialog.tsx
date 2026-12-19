import { t } from "@lingui/core/macro";
import { XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type * as React from "react";
import { createContext, useContext, useRef } from "react";
import { ignoreFieldEscape } from "@/components/ui/field-escape";
import { IconButton } from "@/components/ui/icon-button";
import { role } from "@/components/ui/roles";
import { focusIsFree } from "@/lib/focus-follow";
import { cn } from "@/lib/utils";
import { usePortalContainer } from "./portal-container";

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return (
    <DialogPrimitive.Portal container={usePortalContainer()} data-slot="dialog-portal" {...props} />
  );
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-scrim data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
        className,
      )}
      {...props}
    />
  );
}

const DIALOG_SIZES = {
  compact: "max-w-md",
  form: "max-w-xl",
  "wide-form": "max-w-2xl",
  manager: "max-w-4xl max-h-[85svh]",
  viewer: "max-w-[min(72rem,calc(100vw-2rem))]",
} as const;

const DIALOG_PADDING = {
  default: "p-6 sm:p-7",
  none: "p-0",
} as const;

type DialogSize = keyof typeof DIALOG_SIZES;
type DialogPadding = keyof typeof DIALOG_PADDING;

const DialogHasCloseContext = createContext(true);

function DialogContent({
  className,
  children,
  size = "form",
  padding = "default",
  showCloseButton = true,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onEscapeKeyDown,
  onPointerDownOutside,
  onInteractOutside,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  size?: DialogSize;
  padding?: DialogPadding;
  showCloseButton?: boolean;
}) {
  const focus = useOpenerFocus(onOpenAutoFocus, onCloseAutoFocus);
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "fixed top-[50%] left-[50%] z-50 grid max-h-[calc(100svh-1rem)] w-[calc(100vw-2rem)] translate-x-[-50%] translate-y-[-50%] gap-5 rounded-xl border border-border bg-paper shadow-modal outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
          DIALOG_SIZES[size],
          DIALOG_PADDING[padding],
          className,
        )}
        {...focus}
        onEscapeKeyDown={(event) => {
          ignoreFieldEscape(event);
          onEscapeKeyDown?.(event);
        }}
        onPointerDownOutside={(event) => {
          if (isFloatingOverlayTarget(event.target)) {
            event.preventDefault();
            return;
          }
          onPointerDownOutside?.(event);
        }}
        onInteractOutside={(event) => {
          if (isFloatingOverlayTarget(event.target)) {
            event.preventDefault();
            return;
          }
          onInteractOutside?.(event);
        }}
        {...props}
      >
        <DialogHasCloseContext.Provider value={showCloseButton}>
          {children}
        </DialogHasCloseContext.Provider>
        {showCloseButton ? (
          <DialogPrimitive.Close asChild>
            <IconButton size="sm" label={t`Close`} className="absolute top-4 right-4">
              <XIcon aria-hidden />
            </IconButton>
          </DialogPrimitive.Close>
        ) : null}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

export function isFloatingOverlayTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(
      "[data-sonner-toaster], [data-floating-notice], [data-slot='popover-content']",
    ) !== null
  );
}

type AutoFocusHandler = (event: Event) => void;

function useOpenerFocus(onOpenAutoFocus?: AutoFocusHandler, onCloseAutoFocus?: AutoFocusHandler) {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: (event: Event) => {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      const to = opener.current;
      opener.current = null;
      if (event.defaultPrevented || !to?.isConnected) return;
      event.preventDefault();
      to.focus();
    },
  };
}

function useDismissalFocus(
  onOpenChange: (open: boolean) => void,
  onOpenAutoFocus?: AutoFocusHandler,
) {
  const dismissed = useRef(false);
  const content = useOpenerFocus(
    (event) => {
      dismissed.current = false;
      onOpenAutoFocus?.(event);
    },
    (event) => {
      if (!dismissed.current || !focusIsFree()) event.preventDefault();
    },
  );
  return {
    onOpenChange: (open: boolean) => {
      dismissed.current = !open;
      onOpenChange(open);
    },
    content,
  };
}

// Content must take focus on open or Radix's focus trap never engages and Tab escapes
function focusContentOnOpen(event: Event) {
  event.preventDefault();
  (event.target as HTMLElement | null)?.focus({ preventScroll: true });
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  const hasCloseButton = useContext(DialogHasCloseContext);
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-1.5 text-left", hasCloseButton && "pr-8", className)}
      {...props}
    />
  );
}

function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-body"
      className={cn("-mx-2 min-h-0 overflow-y-auto px-2", className)}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(role.sectionHeading, className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  focusContentOnOpen,
  useDismissalFocus,
  useOpenerFocus,
};
