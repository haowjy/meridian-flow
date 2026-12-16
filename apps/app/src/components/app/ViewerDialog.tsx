import { t } from "@lingui/core/macro";
import { XIcon } from "lucide-react";
import type { ReactNode } from "react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";

export function ViewerDialog({
  open,
  onClose,
  title,
  titleExtra,
  headerActions,
  description,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  titleExtra?: ReactNode;
  headerActions?: ReactNode;
  description: string;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        showCloseButton={false}
        size="viewer"
        padding="none"
        className="flex h-[min(52rem,calc(100svh-3rem))] flex-col gap-0 overflow-hidden"
      >
        <div className="flex items-center gap-2 border-b border-border-subtle py-1.5 pr-3 pl-4">
          <DialogTitle className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium">
            <span className="min-w-0 truncate">{title}</span>
            {titleExtra}
          </DialogTitle>
          {headerActions}
          <DialogClose asChild>
            <IconButton size="sm" label={t`Close`}>
              <XIcon aria-hidden />
            </IconButton>
          </DialogClose>
        </div>
        <DialogDescription className="sr-only">{description}</DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  );
}
