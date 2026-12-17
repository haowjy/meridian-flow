import type { TurnId } from "@meridian/contracts/runtime";
import type { ControlBody } from "@meridian/contracts/threads";
import type { AskResolvedBody, InboxMessage, TargetChangedBody } from "../ports.js";

export function branchBoundCallerTurnId(message: Pick<InboxMessage, "provenance">): TurnId | null {
  return message.provenance.kind === "child" && message.provenance.callerTurnId
    ? (message.provenance.callerTurnId as TurnId)
    : null;
}

export type ControlMessage = InboxMessage & { intent: "control"; body: ControlBody };
export type AskResolvedMessage = InboxMessage & {
  intent: "control";
  body: AskResolvedBody;
};
export type TargetChangedMessage = InboxMessage & {
  intent: "control";
  body: TargetChangedBody;
};

export type InboxWorkSelection =
  | { kind: "batch"; rows: InboxMessage[] }
  | {
      kind: "control";
      control: ControlMessage | AskResolvedMessage | TargetChangedMessage;
      rows: InboxMessage[];
    }
  | { kind: "yield" }
  | { kind: "none" };

export type BoundaryOptions = {
  targetChanged?: boolean;
  completing?: boolean;
};

export function next(
  pending: readonly InboxMessage[],
  at: "run_start" | "boundary",
  options?: BoundaryOptions,
): InboxWorkSelection {
  const continuation = pending.find(isAskResolved);
  if (continuation) {
    const rows = pending.filter((row) => row.intent !== "control");
    return at === "run_start"
      ? {
          kind: "control",
          control: continuation,
          rows,
        }
      : { kind: "none" };
  }

  if (at === "boundary") {
    const rows = pending.filter((row) => row.intent !== "control");
    if (rows.length === 0) return { kind: "none" };
    if (options?.targetChanged && rows.some((row) => row.intent === "message")) {
      return options.completing === false ? { kind: "none" } : { kind: "yield" };
    }
    return { kind: "batch", rows };
  }

  // An anchored /compact edit turn already sits on the active path ahead of any writer
  // follow-up chained after it, so it claims before messages (design.md §4.3).
  const anchoredCompact = pending.find(isAnchoredCompactControl);
  if (anchoredCompact) return { kind: "control", control: anchoredCompact, rows: [] };

  const rows = pending.filter((row) => row.intent !== "control");
  const targetChanged = pending.find(isTargetChanged);
  if (targetChanged) return { kind: "control", control: targetChanged, rows };
  if (pending.some((row) => row.intent === "message")) return { kind: "batch", rows };
  const control = pending.find(isControl);
  if (!control) return { kind: "none" };
  return { kind: "control", control, rows: [] };
}

function isControl(row: InboxMessage): row is ControlMessage {
  return (
    row.intent === "control" &&
    row.body.kind !== "ask_resolved" &&
    row.body.kind !== "target_changed"
  );
}

function isAnchoredCompactControl(row: InboxMessage): row is ControlMessage {
  return row.intent === "control" && row.body.kind === "compact" && Boolean(row.body.editOfTurnId);
}

export function isAskResolved(row: InboxMessage): row is AskResolvedMessage {
  return row.intent === "control" && row.body.kind === "ask_resolved";
}

export function isTargetChanged(row: InboxMessage): row is TargetChangedMessage {
  return row.intent === "control" && row.body.kind === "target_changed";
}

export function prefixRows(eligible: readonly InboxMessage[]): InboxWorkSelection {
  const rows = eligible.filter((row) => row.intent !== "control");
  return rows.length > 0 ? { kind: "batch", rows } : { kind: "none" };
}
