import type { TreeListRef } from "@meridian/contracts/protocol";
import { userActor } from "@meridian/project-tree";
import { useMemo } from "react";
import { useAccountId } from "@/client/account/account-context";
import { TreeActions } from "@/core/project-tree/tree-actions";
import { LIVE_VERSION, type TreeVersion, useTreeVersion } from "@/core/project-tree/tree-version";
import { useTreeList } from "./useProjectTree";

export type TreeActionsList =
  | { kind: "project"; projectId: string | null }
  | { kind: "account" }
  | { kind: "work-scratch"; workId: string }
  | { kind: "lineage-scratch"; rootThreadId: string }
  | null;

export function useTreeActions(list: TreeActionsList, version?: TreeVersion): TreeActions {
  const shown = useTreeVersion();
  const acting = list?.kind === "project" ? (version ?? shown) : LIVE_VERSION;
  const accountId = useAccountId();
  const kind = list?.kind ?? null;
  const listKey =
    list?.kind === "project"
      ? list.projectId
      : list?.kind === "work-scratch"
        ? list.workId
        : list?.kind === "lineage-scratch"
          ? list.rootThreadId
          : null;
  const ref = useMemo<TreeListRef | null>(() => {
    if (!kind) return null;
    if (kind === "project") return listKey ? { kind: "project", projectId: listKey } : null;
    if (kind === "account") return { kind: "account", userId: accountId };
    if (kind === "work-scratch") return listKey ? { kind: "work-scratch", workId: listKey } : null;
    return listKey ? { kind: "lineage-scratch", rootThreadId: listKey } : null;
  }, [kind, listKey, accountId]);
  const { session } = useTreeList(ref);
  return useMemo(
    () =>
      new TreeActions(
        () => session,
        userActor(accountId),
        () => acting,
      ),
    [session, accountId, acting],
  );
}
