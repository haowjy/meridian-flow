export { isOrderKey } from "./structure.js";

import type { PressChanges, PressOptions } from "./changes.js";
import { undoEdits } from "./invert.js";
import type { RoomDocs } from "./room-docs.js";

export function reverseRoomEdits(
  draft: RoomDocs,
  edits: PressChanges["edits"],
  { by }: PressOptions = {},
) {
  if (!draft.live) throw new Error("Expected a draft room copy");
  const forwarded = draft.forward().restore;
  const live = undoEdits(draft.live, edits.live, by).changes;
  const fork = [...forwarded, ...undoEdits(draft, edits.fork, by).changes];
  return { live, fork };
}
