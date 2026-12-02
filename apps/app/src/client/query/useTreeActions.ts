import { userActor } from "@meridian/project-tree";
import { useMemo } from "react";
import { useAccountId } from "@/client/account/account-context";
import { TreeActions } from "@/core/project-tree/tree-actions";
import { LIVE_VERSION, type TreeVersion, useTreeVersion } from "@/core/project-tree/tree-version";
import { useTreeList } from "./useProjectTree";

export function useTreeActions(
  list: { kind: "project"; projectId: string | null } | { kind: "account" },
  version?: TreeVersion,
): TreeActions {
  const shown = useTreeVersion();
  const acting = list.kind === "account" ? LIVE_VERSION : (version ?? shown);
  const accountId = useAccountId();
  const ref = useMemo(
    () =>
      list.kind === "project"
        ? list.projectId
          ? ({ kind: "project", projectId: list.projectId } as const)
          : null
        : ({ kind: "account", userId: accountId } as const),
    [list.kind, accountId, list.kind === "project" ? list.projectId : null],
  );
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
