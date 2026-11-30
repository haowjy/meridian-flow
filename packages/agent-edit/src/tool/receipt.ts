import { CLOSED_OWNER_WHYS, type ReturnedWhy } from "@meridian/contracts/commands";
import type { DocumentRemovalRecord } from "@meridian/contracts/protocol";
import { isEmptyDocument } from "@meridian/prosemirror-schema";
import { type BlockSnapshot, computeEcho, truncateSerializedBlock } from "../apply/echo.js";
import { type CopySummary, copyEdgeLines } from "./copy-receipt.js";
import type { InternalWriteResult } from "./internal-result.js";
import { removalPhrase } from "./removal-copy.js";
import { type ApplySuccessResponseInput, formatApplySuccess } from "./response-format.js";
import type { DocumentCommandName } from "./types.js";

interface AcceptedEdit {
  commandName: DocumentCommandName;
  writeId: string;
  durableWriteId: string;
  touchedBlocks: readonly string[];
  deletedBlocks: readonly string[];
  copied?: CopySummary;
}
export function renderReceipt(
  edit: AcceptedEdit,
  before: readonly BlockSnapshot[],
  after: readonly BlockSnapshot[],
  outcome: Omit<ApplySuccessResponseInput, "echo" | "deletedBlocks" | "copied">,
): InternalWriteResult {
  const deletedIds = new Set(edit.deletedBlocks);
  const echo = computeEcho({
    before,
    after,
    agentTouchedBlocks: edit.touchedBlocks,
    agentDeletedBlocks: edit.deletedBlocks,
  });
  return formatApplySuccess({
    ...outcome,
    echo:
      echo.length || edit.commandName !== "create"
        ? echo
        : [
            {
              mode: "truncated",
              blocks: after.map((block) => truncateSerializedBlock(block.serialized)),
            },
          ],
    deletedBlocks: before.filter((block) => deletedIds.has(block.key)).map((block) => block.hash),
    ...(isEmptyDocument(after.map((block) => block.node)) ? { documentEmpty: true } : {}),
    ...(edit.copied
      ? { copied: { summary: edit.copied, edges: copyEdgeLines(edit.copied, after) } }
      : {}),
  });
}

export function returnedWriteResult(
  why: ReturnedWhy,
  detail: {
    removal?: DocumentRemovalRecord | null;
    thisChat?: string;
    scratch?: boolean;
    review?: boolean;
  } = {},
): InternalWriteResult {
  const place = detail.scratch ? "Scratch" : "draft";
  const message = (() => {
    switch (why) {
      case "document_removed":
        return `Not in the document: this file was ${removalPhrase(detail.removal, detail.thisChat)} and is in the trash, so this edit was not kept anywhere. It can be restored.`;
      case "work_archived":
        return detail.review
          ? "Waiting for review in the archived Work. Unarchive it to review the change."
          : `Saved in the archived Work’s ${place}. Unarchive it to see the change.`;
      case "work_deleted":
        return detail.review
          ? "Waiting for review in the deleted Work. Restore it to review the change."
          : `Saved in the deleted Work’s ${place}. Restore it from Trash to see the change.`;
      case "chat_frozen":
        return detail.review
          ? "Waiting for review in the deleted chat. Restore it to review the change."
          : `Saved in the deleted chat’s ${place}. Restore the chat from Trash to see the change.`;
      case "purged":
        return "The draft is gone. The change could not be kept.";
      case "block_gone":
        return "Not in the document: the block this edit named is gone (the writer deleted, merged or moved it), so it was not kept anywhere.";
    }
  })();
  return {
    status: "returned",
    model: {
      message,
      returned: {
        why,
        ...(CLOSED_OWNER_WHYS.some((reason) => reason === why) ? { kept: true as const } : {}),
        ...(detail.removal ? { removal: detail.removal } : {}),
      },
    },
  };
}
