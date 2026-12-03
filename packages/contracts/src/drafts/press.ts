import type {
  CommandId,
  DocumentId,
  DraftId,
  DraftItemKey,
  ThreadId,
  TurnId,
  WorkId,
} from "../ids.js";
import { parseDraftItemKey } from "../ids.js";

export type PressScope =
  | { kind: "change"; item: DraftItemKey; change: string }
  | { kind: "document"; item: DraftItemKey }
  | { kind: "draft"; draft: DraftId }
  | { kind: "work"; work: WorkId; drafts: DraftId[] };

export type PressAction =
  | { verdict: "apply" | "discard"; scope: PressScope; listId?: string }
  | { verdict: "undo-reply"; scope: { kind: "turn"; thread: ThreadId; turn: TurnId } };

export function pressDrafts(scope: PressAction["scope"]): DraftId[] {
  switch (scope.kind) {
    case "turn":
      return [];
    case "draft":
      return [scope.draft];
    case "work":
      return scope.drafts;
    case "change":
    case "document": {
      const item = parseDraftItemKey(scope.item);
      return item ? [item.draftId] : [];
    }
  }
}

export type PressVerdict = PressAction["verdict"];

export type PressRequest = PressAction & {
  commandId: CommandId;
};

export type SkippedPressList = {
  listId: string;
  reason: "unavailable" | "read-only";
};

export type PressResult = PressAction & {
  status: "pressed";
  commandId: CommandId;
  documents: DocumentId[];
  items: { node: string; tree?: true }[];
  trashed?: string[];
  works?: number[];
  skippedLists?: SkippedPressList[];
};

export type PressUndoResult = {
  status: "unpressed";
  commandId: CommandId;
  pressCommandId: CommandId;
  documents: DocumentId[];
  tree: string[];
  skippedLists?: SkippedPressList[];
};
