import type { TreeListRef } from "@meridian/contracts/protocol";
import type { TreeProjection } from "@meridian/project-tree";
import { userActor } from "@meridian/project-tree";
import { useMemo } from "react";
import { useAccountId, useOptionalTreeLists } from "@/client/account/account-context";
import { useTreeList } from "@/client/query/useProjectTree";
import { useTreeActions } from "@/client/query/useTreeActions";
import { TreeActions } from "@/core/project-tree/tree-actions";
import { LIVE_VERSION, type TreeVersion, useTreeVersion } from "@/core/project-tree/tree-version";

export type EntryActions = {
  project: TreeActions;
  account: TreeActions;
  inList(ref: TreeListRef | undefined): TreeActions;
  holding(node: string): { list: TreeActions; replay: TreeProjection | null };
};

export function useEntryActions(projectId: string, version?: TreeVersion): EntryActions {
  const accountId = useAccountId();
  const registry = useOptionalTreeLists();
  const shown = useTreeVersion();
  const acting = version ?? shown;
  const project = useTreeActions({ kind: "project", projectId }, acting);
  const account = useTreeActions({ kind: "account" });
  const projectList = useTreeList({ kind: "project", projectId });
  const accountList = useTreeList({ kind: "account", userId: accountId });
  const { view } = acting;
  return useMemo(() => {
    const dynamic = new WeakMap<NonNullable<typeof projectList.session>, TreeActions>();
    const actionsOf = (session: NonNullable<typeof projectList.session>) => {
      let actions = dynamic.get(session);
      if (!actions) {
        actions = new TreeActions(
          () => registry?.opened(session.list) ?? null,
          userActor(accountId),
          session.list.kind === "project" ? () => acting : undefined,
        );
        dynamic.set(session, actions);
      }
      return actions;
    };
    return {
      project,
      account,
      inList(ref) {
        if (!ref || (ref.kind === "project" && ref.projectId === projectId)) return project;
        if (ref.kind === "account") return account;
        const session = registry?.opened(ref);
        if (!session) throw new Error("Tree list must be open to edit it");
        return actionsOf(session);
      },
      holding(node) {
        const own = accountList.session?.replay(LIVE_VERSION.view);
        if (own?.nodes.has(node)) return { list: account, replay: own };
        for (const session of registry?.scratchSessions() ?? []) {
          const replay = session.replay();
          if (replay.nodes.has(node)) return { list: actionsOf(session), replay };
        }
        return { list: project, replay: projectList.session?.replay(view) ?? null };
      },
    };
  }, [
    project,
    account,
    projectId,
    projectList.session,
    accountList.session,
    acting,
    view,
    registry,
    accountId,
  ]);
}
