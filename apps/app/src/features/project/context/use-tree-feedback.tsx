import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type ReactNode, useMemo, useSyncExternalStore } from "react";
import { useTreeList } from "@/client/query/useProjectTree";
import { type GoneRow, RowWord } from "@/components/app/RowWord";
import {
  type Bounce,
  clearTreeFeedback,
  type GoneTreeEntry,
  subscribeTreeFeedback,
  treeBounces,
  treeFeedback,
  treeFeedbackRevision,
} from "@/core/project-tree/tree-undo";
import { useTreeVersion } from "@/core/project-tree/tree-version";
import type { TreeView } from "@/core/project-tree/tree-view";

export type TreeRowFeedback = {
  word: (node: string) => ReactNode;
  deleted: (parent: string) => GoneRow<GoneTreeEntry>[];
  end: () => void;
};

export function useTreeFeedback(tree: TreeView | null): TreeRowFeedback {
  const list = tree?.list;
  const { session } = useTreeList(list ?? null);
  const { view } = useTreeVersion();
  const draft = list?.kind === "project" ? view.draft : null;
  const revision = useSyncExternalStore(
    subscribeTreeFeedback,
    treeFeedbackRevision,
    treeFeedbackRevision,
  );
  return useMemo(() => {
    void revision;
    const held = treeFeedback(session);
    const gone = new Map(held?.draft === draft ? held.gone : []);
    const bounces = new Map<string, Bounce>();
    for (const bounce of treeBounces(session)) {
      bounces.set(bounce.record.node, bounce);
      if (bounce.made) gone.set(bounce.record.node, bounce.made);
    }
    return {
      end: () => {
        if (session) clearTreeFeedback(session);
      },
      word: (node) => {
        const bounce = bounces.get(node);
        return bounce ? <BounceWord bounce={bounce} /> : null;
      },
      deleted: (parent) =>
        [...gone].flatMap(([node, was]) =>
          was.parent === parent && !tree?.entry(node)
            ? [{ key: node, row: was, after: was.after }]
            : [],
        ),
    };
  }, [tree, session, draft, revision]);
}

function bounceSaying(bounce: Bounce): {
  word: ReactNode;
  sentence: string;
  copy: { word: ReactNode; label: string; take: () => void } | null;
} {
  const explanation = t`That folder no longer exists.`;
  const { record, typed } = bounce;
  if (typed) {
    const word = <Trans>Copy</Trans>;
    return {
      word,
      sentence: t`That folder no longer exists. Use Copy to save the name you typed.`,
      copy: {
        word,
        label: t`Copy the name you typed`,
        take: () => void navigator.clipboard.writeText(typed),
      },
    };
  }
  return {
    word:
      record.type === "create" ? (
        <Trans>Not created</Trans>
      ) : record.type === "move" ? (
        <Trans>Not moved</Trans>
      ) : record.type === "delete" ? (
        <Trans>Not deleted</Trans>
      ) : record.type === "restore" ? (
        <Trans>Not restored</Trans>
      ) : (
        <Trans>Not renamed</Trans>
      ),
    sentence: explanation,
    copy: null,
  };
}

export function BounceWord({ bounce }: { bounce: Bounce }) {
  const { word, sentence, copy } = bounceSaying(bounce);
  return copy ? (
    <RowWord word={copy.word} label={copy.label} sentence={sentence} onAction={copy.take} />
  ) : (
    <RowWord tone="warning" word={word} sentence={sentence} />
  );
}
