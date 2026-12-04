import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type ReactNode, useMemo, useSyncExternalStore } from "react";
import { useAccountId } from "@/client/account/account-context";
import { useTreeList } from "@/client/query/useProjectTree";
import { useTreeActions } from "@/client/query/useTreeActions";
import { RowWord } from "@/components/app/RowWord";
import {
  clearTreeFeedback,
  type RestoreStep,
  subscribeTreeFeedback,
  treeBounces,
  treeFeedback,
  treeFeedbackRevision,
} from "@/core/project-tree/tree-undo";
import { BounceWord } from "../../context/use-tree-feedback";

const focused = new WeakSet<RestoreStep>();

export function useTrashTreeFeedback(projectId: string, personalSpaceId: string | null) {
  const accountId = useAccountId();
  const project = useTreeList({ kind: "project", projectId }).session;
  const account = useTreeList({ kind: "account", userId: accountId }).session;
  const personal = useTreeList(
    personalSpaceId ? { kind: "project", projectId: personalSpaceId } : null,
  ).session;
  const projectActions = useTreeActions({ kind: "project", projectId });
  const accountActions = useTreeActions({ kind: "account" });
  const personalActions = useTreeActions({ kind: "project", projectId: personalSpaceId });
  const revision = useSyncExternalStore(
    subscribeTreeFeedback,
    treeFeedbackRevision,
    treeFeedbackRevision,
  );
  return useMemo(() => {
    void revision;
    const lists = [
      [project, projectActions],
      [account, accountActions],
      [personal, personalActions],
    ] as const;
    const restored = new Set<string>();
    const words = new Map<string, ReactNode>();
    for (const [session, actions] of lists) {
      const step = treeFeedback(session);
      if (step?.kind === "restore") {
        for (const node of step.nodes) restored.add(node);
        const [first] = step.nodes;
        if (first)
          words.set(first, <RestoreUndo step={step} undo={() => void actions.undo(step)} />);
      }
      for (const bounce of treeBounces(session)) {
        words.set(bounce.record.node, <BounceWord bounce={bounce} />);
      }
    }
    return {
      end: () => {
        for (const [session] of lists) if (session) clearTreeFeedback(session);
      },
      word: (node: string) => words.get(node) ?? null,
      restored: (node: string) => restored.has(node),
    };
  }, [project, projectActions, account, accountActions, personal, personalActions, revision]);
}

function RestoreUndo({ step, undo }: { step: RestoreStep; undo: () => void }) {
  const count = step.nodes.length;
  const { name } = step;
  return (
    <RowWord
      word={<Trans>Undo</Trans>}
      label={count > 1 ? t`Undo restore of ${count} items` : t`Undo restore of ${name}`}
      sentence={
        count > 1 ? t`Restored ${count} items from Trash just now` : t`Restored from Trash just now`
      }
      onAction={undo}
      focus={{
        take: () => {
          if (focused.has(step)) return false;
          focused.add(step);
          return true;
        },
      }}
    />
  );
}
