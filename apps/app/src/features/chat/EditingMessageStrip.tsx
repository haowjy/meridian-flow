import { t } from "@lingui/core/macro";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { EditTarget } from "./useMessageEdit";

export type EditingMessageStripProps = {
  target: EditTarget;
  onJumpToTarget: () => void;
  onCancel: () => void;
};

export function EditingMessageStrip({
  target,
  onJumpToTarget,
  onCancel,
}: EditingMessageStripProps) {
  const heading = target.kind === "compaction" ? t`Editing summary` : t`Editing message`;
  return (
    <div
      data-editing-strip=""
      data-editing-kind={target.kind}
      className="flex items-center gap-[var(--chat-space-inline)] px-3 py-1.5"
    >
      <Pencil className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <button
        type="button"
        onClick={onJumpToTarget}
        data-editing-jump=""
        className="focus-ring flex min-w-0 flex-1 items-baseline gap-1.5 rounded text-left"
      >
        <span className="shrink-0 text-xs font-medium text-foreground">{heading}</span>
        {target.preview ? (
          <span className="min-w-0 truncate text-xs text-muted-foreground">{target.preview}</span>
        ) : null}
      </button>
      <Button type="button" variant="quiet" size="xs" data-editing-cancel="" onClick={onCancel}>
        {t`Cancel`}
      </Button>
    </div>
  );
}
