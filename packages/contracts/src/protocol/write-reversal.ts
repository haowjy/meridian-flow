export type WriteErrorStatus =
  | "not_found"
  | "ambiguous_match"
  | "invalid_write"
  | "document_not_found"
  | "partial_failure"
  | "work_archived"
  | "binary_file"
  | "permission_denied"
  | "internal_error";

export type UndoOutcome =
  | "reversed"
  | "reconciled"
  | "partial"
  | "nothing_to_undo"
  | "expired"
  | "cant_undo_applied"
  | "cant_undo_discarded"
  | "cant_undo_changed"
  | "purged"
  | "insufficient_undo"
  | "nothing_to_revert";

export type WriteStatus = "success" | "returned" | WriteErrorStatus | UndoOutcome;

export const DONE_WRITE_STATUSES = ["success", "reversed", "reconciled"] as const;
export type DoneWriteStatus = (typeof DONE_WRITE_STATUSES)[number];
export const isDoneWriteStatus = (status: string): status is DoneWriteStatus =>
  (DONE_WRITE_STATUSES as readonly string[]).includes(status);
