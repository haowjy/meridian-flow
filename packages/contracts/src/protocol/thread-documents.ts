import type { CommandId, DraftId } from "../ids.js";

export type ThreadDocumentRelationship = "editing" | "reading" | "created";

export type TurnLiveLineageDocumentItem = {
  documentId: string;
  uri: string;
  path: string;
  tree?: "changed" | "deleted";
  removed?: true;
  block?: string;
  folder?: true;
} & ({ scope: "live" } | { scope: "draft"; draft: DraftId });

export type TurnReceiptControl = "undo" | "view_change";

export type TurnDraftState = "pending" | "applied" | "undone" | "discarded";

export interface TurnReceiptChip {
  drafts?: Record<string, TurnDraftState>;
  control: TurnReceiptControl;
  undone?: true;
  restore?: DraftId[];
  restored?: { draft: DraftId; press: CommandId }[];
}

export interface ListTurnLiveLineageResponse {
  documents: TurnLiveLineageDocumentItem[];
  receipt: TurnReceiptChip | null;
}
