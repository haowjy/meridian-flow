import type { DraftId, UserId } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type { DraftItem, DraftListScope, TreeSaw } from "@meridian/contracts/drafts";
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
  folderIds(draftId: DraftId): Promise<{ id: string; listId?: string }[]>;
  listScopes?(draftId: DraftId, accountId: UserId): Promise<DraftListScope[]>;
  /** The cut the draft's rows are read at: call it before reading them. */
  treeCut(draftId: DraftId): Promise<TreeSaw>;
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
        const { items } = await draftItems(command.draft);
        const scopes =
          command.accountId && (await input.listScopes?.(command.draft, command.accountId));
        return items
          .filter((item) => !scopes || scopes.some(({ listId }) => listId === item.listId))
          .map(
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
        const all = command.accountId && (await input.listScopes?.(draftId, command.accountId));
        const lists = all
          ? all.filter((list) => !command.listId || list.listId === command.listId)
          : undefined;
        const saw = lists
          ? (lists.find((list) => command.listId || list.scope === "space")?.saw ?? null)
          : await input.treeCut(draftId);
        const visible = new Set(lists?.map(({ listId }) => listId));
        const inScope = ({ listId }: { listId?: string }) => !lists || visible.has(listId ?? "");
        const items = (await input.reviewItems.list(draftId)).filter(inScope);
        const threadTitles = await input.resolveThreadTitles(
          [...new Set(items.flatMap((item) => item.actorThreadIds))],
          command.accountId,
        );
        const folders = (await input.folderIds(draftId)).filter(inScope);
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
