import { t } from "@lingui/core/macro";
import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import type { ReturnedWriteNotice } from "@meridian/thread-client";

const ownerCopy = {
  work_archived: {
    state: () => t`This Work is archived.`,
    readOnly: () => t`This Work is archived. Unarchive it to edit.`,
    kept: () => t`Saved in the archived Work. Unarchive to see it.`,
    review: () => t`Waiting for review in the archived Work. Unarchive it to review the change.`,
    legacy: () => t`Work archived`,
  },
  work_deleted: {
    state: () => t`This Work is deleted.`,
    readOnly: () => t`This Work is deleted. Restore it to edit.`,
    kept: () => t`Saved in the deleted Work. Restore it to see the change.`,
    review: () => t`Waiting for review in the deleted Work. Restore it to review the change.`,
    legacy: () => t`Work deleted`,
  },
  chat_frozen: {
    readOnly: () => t`This chat was deleted. Restore it to edit.`,
    kept: () => t`Saved in the deleted chat. Restore it to see the change.`,
    review: () => t`Waiting for review in the deleted chat. Restore it to review the change.`,
    legacy: () => t`Chat deleted`,
  },
  purged: { kept: () => t`Draft gone. Change not saved.` },
  block_gone: { legacy: () => t`Paragraph gone` },
};

export function workEndedState(why: "work_archived" | "work_deleted"): string {
  return ownerCopy[why].state();
}

export function workClosedSentence(why: ClosedOwnerWhy): string {
  return ownerCopy[why].readOnly();
}

export function returnedWriteNoticeCopy(notice: ReturnedWriteNotice): string {
  return notice.why === "purged"
    ? ownerCopy.purged.kept()
    : ownerCopy[notice.why][notice.review ? "review" : "kept"]();
}

export function returnedWriteCopy(why: string | null, name: string | null): string {
  switch (why) {
    case "work_archived":
    case "work_deleted":
    case "chat_frozen":
    case "block_gone":
      return ownerCopy[why].legacy();
    default:
      return name ? t`That change wasn't kept in ${name}.` : t`That change wasn't kept.`;
  }
}
