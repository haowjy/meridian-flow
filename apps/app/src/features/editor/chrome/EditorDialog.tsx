import type { Editor } from "@tiptap/core";
import type { ReactNode } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { KeymapBinding } from "@/core/editor/chrome";
import { cn } from "@/lib/utils";

import { useChromeLayer } from "./chrome-layers";

/**
 * A `form` is the shared centered card. A `workspace` is a frame whose only
 * ceiling is the viewport, because the content in it — a diagram on a pan/zoom
 * canvas — is the reason the writer opened the dialog. `svh` rather than `vh`:
 * a phone's URL bar must not clip the header off.
 */
const WORKSPACE_FRAME = "h-[88svh] w-[94vw] max-w-none";

export type EditorDialogSize = "form" | "workspace";

export type EditorDialogProps = {
  editor: Editor | null;
  id: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  showTitle?: boolean;
  size?: EditorDialogSize;
  className?: string;
  /**
   * Keys the dialog answers while it is open, through the layer's own keyboard
   * path. Focus is inside portalled content here, where ProseMirror hears
   * nothing, so this is the route a dialog's shortcut takes instead of a
   * listener on the document.
   */
  keys?: Readonly<Record<string, KeymapBinding>>;
  children: ReactNode;
};

export function EditorDialog({
  editor,
  id,
  open,
  onOpenChange,
  title,
  showTitle = false,
  size = "form",
  className,
  keys,
  children,
}: EditorDialogProps) {
  // Radix carries its own Escape listener, so the kernel must not also
  // dismiss this one; `scope` is what lets a layer opened inside it — a
  // source pane — be recognised as the deeper one.
  const layer = useChromeLayer(editor, {
    id,
    open,
    close: () => onOpenChange(false),
    dismissal: "self",
    keys,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size={size === "workspace" ? "viewer" : "form"}
        className={cn(size === "workspace" && WORKSPACE_FRAME, className)}
        onCloseAutoFocus={layer.onCloseAutoFocus}
        onEscapeKeyDown={layer.onEscapeKeyDown}
      >
        {showTitle ? (
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
        ) : (
          <DialogTitle className="sr-only">{title}</DialogTitle>
        )}
        {layer.scope(children)}
      </DialogContent>
    </Dialog>
  );
}
