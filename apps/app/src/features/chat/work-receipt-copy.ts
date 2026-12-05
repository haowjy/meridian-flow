import { t } from "@lingui/core/macro";
import type { WorkReceipt } from "@meridian/contracts/works";
import type { OwnerNames } from "./document-display-name";

export function workReceiptLine(receipt: WorkReceipt, names?: OwnerNames): string {
  const name = names?.({ kind: "work-id", workId: receipt.workId }) ?? receipt.workName;
  switch (receipt.operation) {
    case "create":
      return t`Created Work ${name}`;
    case "update":
      if (receipt.before?.archived !== receipt.after?.archived) {
        return receipt.after?.archived ? t`Archived Work ${name}` : t`Unarchived Work ${name}`;
      }
      return receipt.changed ? t`Updated Work ${name}` : t`Work ${name} was already up to date`;
    case "delete":
      return t`Deleted Work ${name}`;
  }
}
