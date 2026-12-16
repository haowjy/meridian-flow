import { plural, t } from "@lingui/core/macro";
import type { WorkDraft } from "@meridian/contracts/drafts";
import { workDraftName } from "@meridian/contracts/drafts";
import {
  useDraftCommandOwner,
  useOptionalContextRemovalCoordinator,
  useOptionalPresentedDocuments,
} from "@/client/account/account-context";
import { deleteNoticeKey } from "@/client/draft-commands/draft-notices";
import { useDisplayedThread } from "@/client/query/useDisplayedThread";
import { useDraftOnly } from "@/client/query/useOwnerDrafts";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { notifyFailure } from "@/components/app/failure-toast";
import { useOptionalChatOnScreen } from "@/features/project/side/SideView";
import type { ShellTreeVersion } from "@/features/project/tree-version";
import type { DraftVersion } from "./DraftSwitcher";
import { nextDraftName } from "./draft-names";

export function workDraftVersions(
  list: readonly WorkDraft[],
  current: (draftId: string) => boolean,
  pick: (draftId: string) => void,
  chatDraftId: string | null = null,
): DraftVersion[] {
  return list.map((draft) => {
    const changes = draft.pendingDocumentCount + draft.pendingFolderCount;
    const phrase = changes > 0 ? plural(changes, { one: "# change", other: "# changes" }) : null;
    return {
      key: draft.id,
      name: workDraftName(draft),
      note: phrase ? (
        <span className="tabular-nums" title={phrase}>
          <span aria-hidden>{changes}</span>
          <span className="sr-only">{phrase}</span>
        </span>
      ) : undefined,
      current: current(draft.id),
      chat: draft.id === chatDraftId,
      scope: true,
      onSelect: () => pick(draft.id),
    };
  });
}

export function useWorkDraftMenu(
  projectId: string,
  shell: ShellTreeVersion | null,
  shownId: string | null,
  pick?: (draftId: string) => void,
  /** Stops showing a deleted draft that isn't the sidebar's, such as a document's pinned one. */
  leaveOther?: () => void,
): {
  drafts: DraftVersion[];
  currentName: string | undefined;
  onNewDraft: (() => void) | undefined;
  onDeleteDraft: (() => void) | undefined;
} | null {
  const { canEditSpace } = useSpaceRole(projectId);
  const { notices } = useDraftCommandOwner();
  const presented = useOptionalPresentedDocuments();
  const removal = useOptionalContextRemovalCoordinator();
  const draftOnly = useDraftOnly(projectId, shownId);
  const chat = useDisplayedThread(projectId, useOptionalChatOnScreen());
  const chatDraftId = chat?.effectiveAiWriteMode === "draft" ? chat.draftId : null;
  const state = shell?.workDrafts;
  if (!shell || !state?.drafts) return null;
  const list = state.drafts;
  const shown = list.find((draft) => draft.id === shownId);
  const choose = pick ?? shell.pick;
  const drafts = workDraftVersions(list, (draftId) => draftId === shownId, choose, chatDraftId);
  return {
    drafts,
    currentName: shown ? workDraftName(shown) : undefined,
    onNewDraft: canEditSpace
      ? () => {
          const id = state.create(nextDraftName(list));
          if (id) choose(id);
        }
      : undefined,
    onDeleteDraft:
      canEditSpace && shown
        ? () => {
            const deleteCommand = state.remove(shown);
            const name = workDraftName(shown);
            const main = presented?.mainDocumentId(projectId) ?? null;
            let notice: number | null = null;
            if (main && draftOnly(main))
              removal?.leaveDraftOnly(projectId, main, (landing) => {
                if (notice !== null) notices.landed(notice, landing);
              });
            const wasSidebars = shown.id === shell.draftId;
            if (wasSidebars) shell.leave();
            else leaveOther?.();
            notice = notices.showDiscard({
              projectId,
              draftId: deleteNoticeKey(projectId),
              surface: main
                ? { kind: "page", documentId: main, draftId: null }
                : { kind: "landing" },
              scope: "draft-deleted",
              name,
              documentIds: [main ?? shown.id],
              undo: async () => {
                const deleteId = await deleteCommand;
                if (!deleteId) return true;
                const outcome = await state.restore(shown, deleteId);
                if (outcome === "restored") (wasSidebars ? shell.pick : choose)(shown.id);
                if (outcome === "restored" || outcome === "aborted") return true;
                if (outcome === "unavailable") {
                  notifyFailure({
                    key: `draft-restore:${shown.id}`,
                    title: t`${name} can't be brought back`,
                    brief: true,
                  });
                  return true;
                }
                notifyFailure({
                  key: `draft-restore:${shown.id}`,
                  title: t`Couldn't restore ${name}`,
                  brief: true,
                });
                return false;
              },
            });
          }
        : undefined,
  };
}
