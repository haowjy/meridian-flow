import type { DraftId, TurnId } from "@meridian/contracts";
import { useEffect, useSyncExternalStore } from "react";
import type { WorkDraftCommands } from "@/features/draft-review/usePressCommands";
import { UndoCell } from "./UndoCell";

export function TurnRestoreSlot({
  commands,
  turn,
  draft,
  documents,
  name,
  offered,
  named,
  readAt,
}: {
  commands: WorkDraftCommands;
  turn: TurnId;
  draft: DraftId;
  documents: readonly string[];
  name: string | null;
  offered: boolean;
  named: string | null | undefined;
  readAt: number;
}) {
  const { owner } = commands;
  useSyncExternalStore(owner.subscribe, owner.snapshot, owner.snapshot);
  useEffect(
    () => commands.syncRestore(turn, draft, named, readAt),
    [commands, turn, draft, named, readAt],
  );
  const entry = owner.restore(turn, draft);
  if (!entry && !offered) return null;
  return (
    <UndoCell
      draft
      state={
        entry?.kind === "in-force"
          ? {
              kind: "redo",
              name,
              pending: entry.press.undoing,
              onPress: () => commands.undoRestore(turn, draft),
            }
          : {
              kind: "undo",
              name,
              pending: entry?.kind === "sending",
              onPress: () => commands.restoreTurn(turn, draft, documents),
            }
      }
    />
  );
}
