import { t } from "@lingui/core/macro";
import type { ControlBody } from "@meridian/contracts/threads";
import type { QueuedControlStatus } from "./thread-controls";

export function controlStatusCopy(_control: ControlBody, status: QueuedControlStatus): string {
  switch (status) {
    case "sending":
    case "queued":
    case "withdraw_failed":
      return t`Summary queued`;
    case "failed":
      return t`Couldn't queue the summary.`;
  }
}

export function writeTargetSwitchedCopy(
  draftId: string | null,
  draftLabel?: string | null,
): string {
  if (draftId === null) return t`Switched to Auto-apply`;
  return draftLabel ? t`Switched to ${draftLabel}` : t`Switched to draft`;
}

export function controlAlreadyStartedCopy(_control: ControlBody): string {
  return t`This summary already started.`;
}

export function controlWithdrawnCopy(_control: ControlBody): string {
  return t`Summary stopped`;
}

export function controlWithdrawFailedCopy(_control: ControlBody): string {
  return t`Couldn't stop the summary`;
}

export function controlWithdrawText(_control: ControlBody): string {
  return t`Stop`;
}

export function controlWithdrawLabel(_control: ControlBody): string {
  return t`Stop summarizing`;
}
