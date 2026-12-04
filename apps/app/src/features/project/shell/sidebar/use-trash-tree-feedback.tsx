import { type ReactNode, useMemo, useSyncExternalStore } from "react";
import { useAccountId } from "@/client/account/account-context";
import { useTreeList } from "@/client/query/useProjectTree";
import {
  clearTreeFeedback,
  subscribeTreeFeedback,
  treeBounces,
  treeFeedbackRevision,
} from "@/core/project-tree/tree-undo";
import { BounceWord } from "../../context/use-tree-feedback";

export function useTrashTreeFeedback(projectId: string, personalSpaceId: string | null) {
  const accountId = useAccountId();
  const project = useTreeList({ kind: "project", projectId }).session;
  const account = useTreeList({ kind: "account", userId: accountId }).session;
  const personal = useTreeList(
    personalSpaceId ? { kind: "project", projectId: personalSpaceId } : null,
  ).session;
  const revision = useSyncExternalStore(
    subscribeTreeFeedback,
    treeFeedbackRevision,
    treeFeedbackRevision,
  );
  return useMemo(() => {
    void revision;
    const lists = [project, account, personal];
    const words = new Map<string, ReactNode>();
    for (const session of lists) {
      for (const bounce of treeBounces(session)) {
        words.set(bounce.record.node, <BounceWord bounce={bounce} />);
      }
    }
    return {
      end: () => {
        for (const session of lists) if (session) clearTreeFeedback(session);
      },
      word: (node: string) => words.get(node) ?? null,
    };
  }, [project, account, personal, revision]);
}
