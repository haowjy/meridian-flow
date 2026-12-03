import type { DraftId, UserId } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type { DraftItem, DraftListScope } from "@meridian/contracts/drafts";
import { sourcePathOf } from "@meridian/contracts/protocol";
import type { CollabDrafts, ModelDraftRow } from "../contracts.js";
import type { DocumentCommands } from "./document-commands.js";
import type { DraftReviewIdentity } from "./draft-review-identity.js";
import type { DraftReviewItem, DraftReviewItems } from "./draft-review-items.js";
import type { WorkDraftPendingStore } from "./ports/work-draft-pending-store.js";

export function createWorkDraftReviewService(input: {
  reviewItems: DraftReviewItems;
  identity: DraftReviewIdentity;
  commands: DocumentCommands;
  purgeDiscards: CollabDrafts["draftReview"]["purgeDiscards"];
  resolveThreadTitles(
    threadIds: readonly string[],
    accountId?: string,
  ): Promise<ReadonlyMap<string, string>>;
  folderIds(draftId: DraftId, lists: readonly string[]): Promise<{ id: string; listId: string }[]>;
  listScopes(draftId: DraftId, accountId: UserId, listId?: string): Promise<DraftListScope[]>;
  pending: Pick<WorkDraftPendingStore, "listDraftsChangingDocument" | "countPendingInProject">;
}): Pick<CollabDrafts, "draftReview"> {
  async function draftItems(
    draft: DraftId,
  ): Promise<{ draftId: DraftId; items: DraftReviewItem[] }> {
    return { draftId: draft, items: await input.reviewItems.list(draft) };
  }

  return {
    draftReview: {
      purgeDiscards: input.purgeDiscards,
      async list(command) {
        const scopes = command.accountId
          ? await input.listScopes(command.draft, command.accountId)
          : undefined;
        const items = await input.reviewItems.list(
          command.draft,
          scopes?.map(({ listId }) => listId),
        );
        return items.map(
          (item): ModelDraftRow => ({
            documentId: item.documentId,
            documentName: item.documentName,
            contextLocation: reviewContextLocation(item.path),
            ...(item.isNew ? { createdDocument: true } : {}),
          }),
        );
      },
      async listItems(command) {
        const draftId = command.draft;
        // The vector first: rows read after it are at least as new, so a press never lands what
        // its rows didn't show.
        const lists = await input.listScopes(draftId, command.accountId, command.listId);
        const saw = lists.find((list) => command.listId || list.scope === "space")?.saw ?? null;
        const visible = lists.filter(({ saw }) => saw !== null).map(({ listId }) => listId);
        const [items, folders] = await Promise.all([
          input.reviewItems.list(draftId, visible),
          input.folderIds(draftId, visible),
        ]);
        const threadTitles = await input.resolveThreadTitles(
          [...new Set(items.flatMap((item) => item.actorThreadIds))],
          command.accountId,
        );
        return { items, folders, threadTitles, saw, lists };
      },
      pendingDocumentCount: (projectId, accountId) =>
        input.pending.countPendingInProject(projectId, accountId),
      draftsChangingDocument: (command) => input.pending.listDraftsChangingDocument(command),
      items: (command) => draftItems(command.draft),
      resolveItem: (command) => input.identity.resolveReviewItem(command),
      resolveItemInDraft: (command) => input.identity.resolveReviewItemInDraft(command),
      lookupCommand: (envelope) => input.commands.lookup(envelope),
      awaitCommand: (envelope) => input.commands.await(envelope),
    },
  };
}

export function reviewContextLocation(uri: string | null): DraftItem["contextLocation"] {
  if (!uri) return null;
  const parsed = parseToolAddress(uri);
  const source = parsed && sourcePathOf(parsed);
  return source ? { scheme: source.scheme, path: `/${source.path}` } : null;
}
