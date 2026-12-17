import type { DraftId } from "@meridian/contracts";
import type { Draft, DraftStore } from "../../domain/ports/draft-store.js";

export function createInMemoryDraftStore(
  entries: readonly { draft: Draft; threadIds?: readonly string[] }[],
): DraftStore {
  const rows = new Map(entries.map((entry) => [entry.draft.id, entry]));
  return {
    async ownerOf(draftId) {
      const entry = rows.get(draftId);
      return entry ? { draft: entry.draft, handle: null } : null;
    },
    readForWrite: async (draftId) => rows.get(draftId)?.draft ?? null,
    byIds: async (draftIds) => draftIds.flatMap((id) => rows.get(id)?.draft ?? []),
    async namedBy({ workId }) {
      return entries.flatMap(({ draft }) => (draft.workId === workId ? [draft.id as DraftId] : []));
    },
  };
}
