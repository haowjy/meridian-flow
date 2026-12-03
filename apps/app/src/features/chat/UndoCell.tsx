import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type CellState =
  | { kind: "undo" | "redo"; name?: string | null; pending: boolean; onPress: () => void }
  | { kind: "undone" };

export function UndoCell({ state, draft }: { state: CellState | null; draft?: boolean }) {
  const action = state?.kind === "undo" || state?.kind === "redo" ? state : null;
  const redo = action?.kind === "redo";
  const name = action?.name;
  return (
    <span
      className={cn(
        "ml-auto flex shrink-0 items-center justify-end",
        draft ? "min-w-36" : "min-w-30",
      )}
    >
      {state?.kind === "undone" || redo ? (
        <span className="text-muted-foreground" role="status">
          {redo ? <Trans>Undone in draft</Trans> : <Trans>Undone</Trans>}
        </span>
      ) : null}
      {action ? (
        <Button
          type="button"
          variant="quiet"
          size="meta"
          disabled={action.pending}
          aria-label={
            name && !action.pending ? (redo ? t`Redo in ${name}` : t`Undo in ${name}`) : undefined
          }
          onClick={(event) => {
            event.stopPropagation();
            action.onPress();
          }}
          className="text-jade-text"
        >
          {redo ? (action.pending ? t`Redoing…` : t`Redo`) : action.pending ? t`Undoing…` : t`Undo`}
        </Button>
      ) : null}
    </span>
  );
}
