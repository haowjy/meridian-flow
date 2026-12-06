import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";

type CellState =
  | { kind: "undo" | "redo"; pending: boolean; onPress: () => void }
  | { kind: "undone" }
  | { kind: "compacted" };

export function UndoCell({ state }: { state: CellState | null }) {
  const action = state?.kind === "undo" || state?.kind === "redo" ? state : null;
  const redo = action?.kind === "redo";
  return (
    <span className="ml-auto flex min-w-30 shrink-0 items-center justify-end">
      {state?.kind === "undone" || redo ? (
        <span className="text-muted-foreground" role="status">
          <Trans>Undone</Trans>
        </span>
      ) : state?.kind === "compacted" ? (
        <span className="text-muted-foreground" role="status">
          <Trans>Too old to undo</Trans>
        </span>
      ) : null}
      {action ? (
        <Button
          type="button"
          variant="quiet"
          size="meta"
          disabled={action.pending}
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
