import type { TreeListRef } from "@meridian/contracts/protocol";
import { userActor } from "@meridian/project-tree";
import { type KeyboardEvent, useMemo, useRef } from "react";
import { useAccountId } from "@/client/account/account-context";
import { useTreeList } from "@/client/query/useProjectTree";
import { followFocusFrom } from "@/components/app/RowWord";
import { undoLatest } from "@/core/project-tree/tree-undo";
import { LIVE_VERSION, type TreeVersion } from "@/core/project-tree/tree-version";
import { entryRowOf } from "../../context/use-tree-notice-words";

const isUndoKey = (event: KeyboardEvent) =>
  (event.key === "z" || event.key === "Z") &&
  (event.ctrlKey || event.metaKey) &&
  !event.shiftKey &&
  !event.altKey;

function isTextField(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest("input, textarea, [contenteditable]") !== null)
  );
}

export function useSidebarUndo(
  projectId: string,
  version: TreeVersion,
  scratchRef: TreeListRef | null,
  personalRef: TreeListRef | null = null,
) {
  const accountId = useAccountId();
  const project = useTreeList({ kind: "project", projectId });
  const personal = useTreeList(personalRef);
  const account = useTreeList({ kind: "account", userId: accountId });
  const scratch = useTreeList(scratchRef);
  const pressing = useRef(false);
  return useMemo(
    () => ({
      handles(event: KeyboardEvent): boolean {
        if (event.defaultPrevented || !isUndoKey(event) || isTextField(event.target)) return false;
        event.preventDefault();
        return true;
      },
      press(list: "project" | "personal" | "account" | "scratch") {
        const { session, snapshot } =
          list === "scratch"
            ? scratch
            : list === "personal"
              ? personal
              : list === "account"
                ? account
                : project;
        if (!session || snapshot?.readOnly || pressing.current) return;
        pressing.current = true;
        const from = document.activeElement;
        const follow = from ? followFocusFrom(from) : null;
        const { view } = list === "project" || list === "personal" ? version : LIVE_VERSION;
        void undoLatest(session, view, userActor(accountId))
          .then((outcome) => {
            const [node] = outcome.kind === "undone" ? outcome.nodes : [];
            if (node && follow) follow(() => entryRowOf(node));
          })
          .finally(() => {
            pressing.current = false;
          });
      },
    }),
    [account, personal, project, scratch, version, accountId],
  );
}
