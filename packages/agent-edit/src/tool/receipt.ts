import { CLOSED_OWNER_WHYS, type ReturnedWhy } from "@meridian/contracts/commands";
import type { DocumentRemovalRecord } from "@meridian/contracts/protocol";
import { isEmptyDocument } from "@meridian/prosemirror-schema";
import { computeEcho, type DocumentSnapshot } from "../apply/echo.js";
import type { ShownLinkLedger } from "../links/shown.js";
import type { DocumentView } from "../view/document-view.js";
import type { InternalWriteResult } from "./internal-result.js";
import type { AgentEditBlockGroup } from "./model-result.js";
import { removalPhrase } from "./removal-copy.js";
import { type ApplySuccessResponseInput, formatApplySuccess } from "./response-format.js";
import type { DocumentCommandName } from "./types.js";

interface AcceptedEdit {
  commandName: DocumentCommandName;
  touchedBlocks: readonly string[];
  deletedBlocks: readonly string[];
  labelIds?: readonly string[];
}
export function renderReceipt(
  view: DocumentView,
  ledger: ShownLinkLedger,
  edit: AcceptedEdit,
  previous: DocumentSnapshot,
  current: DocumentSnapshot,
  outcome: Omit<ApplySuccessResponseInput, "blocks" | "deletedBlocks">,
): InternalWriteResult {
  const { blocks: before } = previous;
  const { blocks: after } = current;
  const deletedIds = new Set(edit.deletedBlocks);
  const echo = computeEcho({
    before,
    after,
    agentTouchedBlocks: edit.touchedBlocks,
    agentDeletedBlocks: edit.deletedBlocks,
  });
  if (!echo.length && edit.commandName === "create")
    echo.push({ mode: "truncated", blocks: [...after] });
  const afterLabels = view.labels(current.projection);
  const labelById = new Map(after.map(({ key }, index) => [key, afterLabels[index]]));
  const blocks: AgentEditBlockGroup[] = [];
  for (const hunk of echo) {
    for (const { key, body, node } of hunk.blocks) {
      ledger.record(key, node, body);
      const changed = hunk.mode === "full";
      const shown = changed ? body : view.contextBody(body);
      const extent = shown === body ? "full" : "prefix";
      const relation = changed ? "changed" : "context";
      const item = { blockId: key, hash: labelById.get(key) as string, body: shown };
      const last = blocks.at(-1);
      if (last?.extent === extent && last.relation === relation) last.items.push(item);
      else if (extent === "prefix") blocks.push({ extent, relation: "context", items: [item] });
      else blocks.push({ extent, relation, items: [item] });
    }
  }
  const beforeLabels = !deletedIds.size
    ? new Map<string, string>()
    : (view.numbering?.labels(edit.labelIds ?? before.map(({ key }) => key)) ??
      new Map(view.labels(previous.projection).map((label, index) => [before[index].key, label])));
  return formatApplySuccess({
    ...outcome,
    blocks,
    removedCount: deletedIds.size,
    shifts:
      view.numbering && edit.labelIds && blocks.length
        ? numberShifts(
            edit.labelIds,
            after.map(({ key }) => key),
          )
        : undefined,
    deletedBlocks: [...beforeLabels].flatMap(([key, label]) =>
      deletedIds.has(key) ? [label] : [],
    ),
    ...(isEmptyDocument(after.map((block) => block.node)) ? { documentEmpty: true } : {}),
  });
}

function numberShifts(before: readonly string[], after: readonly string[]) {
  const positions = new Map(after.map((id, index) => [id, index]));
  const shifts: { first: number; last: number; by: number }[] = [];
  before.forEach((id, index) => {
    const position = positions.get(id);
    if (position === undefined || position === index) return;
    const by = position - index;
    const number = index + 1;
    const last = shifts.at(-1);
    if (last?.by === by && last.last === index) last.last = number;
    else shifts.push({ first: number, last: number, by });
  });
  return shifts.map(({ first, last, by }) =>
    last === before.length ? { first, by } : { first, last, by },
  );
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
