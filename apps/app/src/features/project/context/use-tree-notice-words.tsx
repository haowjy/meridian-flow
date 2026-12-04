import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type ReactNode, useCallback, useMemo, useSyncExternalStore } from "react";
import { useAccountId } from "@/client/account/account-context";
import { useTreeList } from "@/client/query/useProjectTree";
import { useTreeActions } from "@/client/query/useTreeActions";
import { type GoneRow, RowWord } from "@/components/app/RowWord";
import {
  type Bounce,
  endTreeNotice,
  subscribeTreeNotices,
  type TreeStep,
  treeBounces,
  treeNotice,
  treeNoticeRevision,
  type Was,
} from "@/core/project-tree/tree-undo";
import type { TreeView } from "@/core/project-tree/tree-view";
import { useEntryActions } from "./entry-drag/entry-actions";

export type TreeNoticeWords = {
  word: (node: string, gone?: boolean) => ReactNode;
  deleted: (parent: string) => GoneRow<Was>[];
  restored: (node: string) => boolean;
  header: ReactNode;
  end: () => void;
};

export type NoticePlace = {
  holds: (node: string) => boolean;
  parent: (node: string) => string | null;
  open: (folder: string) => boolean;
};

export function treePlace(
  tree: TreeView,
  isExpanded: (folder: string) => boolean,
  rootId: string = tree.root.entryId,
): NoticePlace {
  return {
    holds: (node) => node === rootId || tree.entry(node) !== null,
    parent: (node) => (node === rootId ? null : (tree.entry(node)?.parentId ?? null)),
    open: (folder) => folder === rootId || isExpanded(folder),
  };
}

export const NOWHERE: NoticePlace = { holds: () => false, parent: () => null, open: () => false };

const focused = new WeakSet<TreeStep>();

export const entryRowOf = (node: string) =>
  document.querySelector<HTMLElement>(
    `[data-entry-key="file:${CSS.escape(node)}"], [data-entry-key="folder:${CSS.escape(node)}"]`,
  );

export function useTreeNoticeWords(
  projectId: string,
  place: NoticePlace,
  trash?: { personalSpaceId: string | null },
): TreeNoticeWords {
  const accountId = useAccountId();
  const project = useTreeList({ kind: "project", projectId }).session;
  const account = useTreeList({ kind: "account", userId: accountId }).session;
  const personalSpaceId = trash?.personalSpaceId ?? null;
  const personal = useTreeList(
    personalSpaceId ? { kind: "project", projectId: personalSpaceId } : null,
  ).session;
  const personalActions = useTreeActions({ kind: "project", projectId: personalSpaceId });
  const inTrash = trash !== undefined;
  const actions = useEntryActions(projectId);
  const revision = useSyncExternalStore(
    subscribeTreeNotices,
    treeNoticeRevision,
    treeNoticeRevision,
  );
  const end = useCallback(() => {
    for (const session of [project, account, personal]) if (session) endTreeNotice(session);
  }, [project, account, personal]);
  return useMemo(() => {
    void revision;
    const steps = [
      { step: treeNotice(project), list: actions.project },
      { step: treeNotice(account), list: actions.account },
      { step: treeNotice(personal), list: personalActions },
    ].flatMap(({ step, list }) =>
      step && (step.gesture !== "restore" || inTrash) ? [{ step, list }] : [],
    );
    const bounced = [project, account, personal].flatMap((session) => treeBounces(session));
    const gone = new Map<string, Was>();
    for (const { step } of steps)
      if (step.gesture === "delete")
        for (const node of step.nodes) {
          const was = step.was.get(node);
          if (was) gone.set(node, was);
        }
    for (const { record, made } of bounced) if (made) gone.set(record.node, made);
    const parentOf = (node: string) =>
      place.holds(node) ? place.parent(node) : (gone.get(node)?.parent ?? null);
    const holds = (node: string): boolean => {
      if (place.holds(node)) return true;
      const was = gone.get(node);
      return was !== undefined && place.holds(was.parent);
    };
    const drawn = (node: string): boolean => {
      for (let at = node, hops = 0; hops < 1000; hops += 1) {
        const above = parentOf(at);
        if (above === null) return holds(at);
        if (!place.open(above)) return false;
        at = above;
      }
      return false;
    };
    const words = new Map<string, (gone: boolean) => ReactNode>();
    let header: ReactNode = null;
    const put = (nodes: readonly string[], word: (node: string, gone: boolean) => ReactNode) => {
      const own = nodes.filter((node) => holds(node) && drawn(node));
      for (const node of own) if (!words.has(node)) words.set(node, (gone) => word(node, gone));
      const first = nodes.find(holds);
      if (own.length > 0 || first === undefined) return;
      let above = parentOf(first);
      while (above !== null && !drawn(above)) above = parentOf(above);
      if (above !== null && place.parent(above) !== null && !words.has(above))
        words.set(above, () => word(first, false));
      else header ??= word(first, false);
    };
    for (const bounce of [...bounced].reverse())
      if (holds(bounce.record.node) && drawn(bounce.record.node) && !words.has(bounce.record.node))
        words.set(bounce.record.node, () => (
          <BounceWord key={bounce.record.node} bounce={bounce} />
        ));
    for (const { step, list } of steps) {
      const takes = step.gesture === "delete" || step.gesture === "restore";
      const nodes = step.gesture === "restore" ? step.nodes.slice(0, 1) : step.nodes;
      put(nodes, (node, gone) => (
        <RowWord
          key={node}
          word={<Trans>Undo</Trans>}
          label={undoLabel(step, node)}
          sentence={stepSentence(step, node)}
          onAction={() => void list.undo(step)}
          focus={
            takes && gone
              ? {
                  take: () => {
                    if (focused.has(step) || step.nodes[0] !== node) return false;
                    focused.add(step);
                    return true;
                  },
                  back: () => entryRowOf(node),
                }
              : undefined
          }
        />
      ));
    }
    return {
      end,
      header,
      word: (node, gone = false) => words.get(node)?.(gone) ?? null,
      deleted: (parent) =>
        [...gone].flatMap(([node, was]) =>
          was.parent === parent ? [{ key: node, row: was, after: was.after }] : [],
        ),
      restored: (node) =>
        steps.some(({ step }) => step.gesture === "restore" && step.nodes.includes(node)),
    };
  }, [revision, project, account, personal, personalActions, actions, end, place, inTrash]);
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

function BounceWord({ bounce }: { bounce: Bounce }) {
  const { word, sentence, copy } = bounceSaying(bounce);
  return copy ? (
    <RowWord word={copy.word} label={copy.label} sentence={sentence} onAction={copy.take} />
  ) : (
    <RowWord tone="warning" word={word} sentence={sentence} />
  );
}

function undoLabel(step: TreeStep, node: string): string {
  const name = step.was.get(node)?.name ?? "";
  switch (step.gesture) {
    case "delete":
      return t`Undo delete of ${name}`;
    case "rename":
      return t`Undo rename of ${name}`;
    case "move":
      return t`Undo move of ${name}`;
    case "restore":
      return step.nodes.length > 1
        ? t`Undo restore of ${step.nodes.length} items`
        : t`Undo restore of ${name}`;
    case "create":
      return t`Undo`;
  }
}

function stepSentence(step: TreeStep, node: string): string {
  const count = step.nodes.length;
  const was = step.was.get(node);
  switch (step.gesture) {
    case "delete": {
      if (count <= 1) return t`Deleted just now`;
      const names = step.nodes.map((id) => step.was.get(id)?.name).filter(Boolean);
      return names.length === count && names.length <= 4
        ? t`Deleted ${names.join(", ")} just now`
        : t`Deleted ${count} items just now`;
    }
    case "rename": {
      const name = was?.name ?? "";
      return t`Renamed from ${name} just now`;
    }
    case "move": {
      if (count > 1) return t`Moved ${count} items just now`;
      const folder = was?.folder;
      return folder ? t`Moved from ${folder} just now` : t`Moved just now`;
    }
    case "restore":
      return count > 1
        ? t`Restored ${count} items from Trash just now`
        : t`Restored from Trash just now`;
    case "create":
      return "";
  }
}
