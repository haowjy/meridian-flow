import { plural, t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { Trans } from "@lingui/react/macro";
import { type ReactNode, useSyncExternalStore } from "react";
import {
  useDraftCommandOwner,
  useOptionalDraftCommandOwner,
} from "@/client/account/account-context";
import type { DraftNotice } from "@/client/draft-commands/draft-notices";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import { ActionNotice } from "@/components/app/ActionNotice";
import { RowWord } from "@/components/app/RowWord";
import { documentDisplayName } from "@/features/chat/document-display-name";
import { skippedSpaceLabels } from "./skipped-space-labels";

export function useDraftNotice(draftId: string): DraftNotice | null {
  const { notices } = useDraftCommandOwner();
  return useSyncExternalStore(
    notices.subscribe,
    () => (draftId ? notices.get(draftId) : null),
    () => null,
  );
}

const noSubscription = () => () => {};

export function useSurfaceNotice(keys: readonly string[]): DraftNotice | null {
  const notices = useOptionalDraftCommandOwner()?.notices;
  return useSyncExternalStore(
    notices?.subscribe ?? noSubscription,
    () => {
      for (const key of keys) {
        const notice = notices?.get(key);
        if (notice) return notice;
      }
      return null;
    },
    () => null,
  );
}

export function useDocumentNotice(
  projectId: string,
  documentId: string | null,
  draftId: string | null = null,
): DraftNotice | null {
  const { notices } = useDraftCommandOwner();
  return useSyncExternalStore(
    notices.subscribe,
    () => notices.forDocument(projectId, documentId, draftId),
    () => null,
  );
}

export function useDiscardingNotice(documentId: string | null): DraftNotice | null {
  const { notices } = useDraftCommandOwner();
  return useSyncExternalStore(
    notices.subscribe,
    () => (documentId ? notices.discarding(documentId) : null),
    () => null,
  );
}

export function DraftNoticeLine({
  notice,
  className,
}: {
  notice: DraftNotice;
  className?: string;
}) {
  useLingui();
  const skipped = skippedSpaceLabels(notice.skippedLists ?? []);
  const withSkipped = (sentence: string | ((name: string) => string)) => {
    if (skipped.length === 0) return sentence;
    const append = (text: string) => skipped.reduce((line, reason) => t`${line} ${reason}.`, text);
    return typeof sentence === "string"
      ? append(sentence)
      : (name: string) => append(sentence(name));
  };
  if (notice.kind === "restored") {
    const sentence =
      notice.surface.kind === "reply"
        ? notice.count === 0
          ? skipped.map((reason) => t`${reason}.`).join(" ")
          : notice.surface.verdict === "undo"
            ? withSkipped(
                plural(notice.count, { one: "# change undone.", other: "# changes undone." }),
              )
            : withSkipped(
                plural(notice.count, { one: "# change redone.", other: "# changes redone." }),
              )
        : withSkipped(
            notice.documentsOnly
              ? plural(notice.count, {
                  one: "# document restored.",
                  other: "# documents restored.",
                })
              : plural(notice.count, { one: "# item restored.", other: "# items restored." }),
          );
    return (
      <ActionNotice
        data-command-notice="restored"
        sentence={sentence}
        onDismiss={notice.dismiss}
        className={className}
      />
    );
  }
  if (notice.kind === "applied") {
    const [first] = notice.documents;
    if (!first) return null;
    const { trashed } = notice;
    const name = notice.surface.kind === "page" && !notice.change ? first.name : null;
    let sentence: string | ((name: string) => string);
    if (name) {
      sentence = (name) =>
        trashed ? t`${name} applied. (${trashed} trashed)` : t`${name} applied.`;
    } else if (trashed) {
      const count = notice.documents.length;
      sentence = plural(count, {
        one: `# change applied. (${trashed} trashed)`,
        other: `# changes applied. (${trashed} trashed)`,
      });
    } else if (notice.surface.kind === "strip") {
      sentence = plural(notice.documents.length, {
        one: "# change applied.",
        other: "# changes applied.",
      });
    } else {
      sentence = t`Change applied.`;
    }
    return (
      <ActionNotice
        data-command-notice="applied"
        sentence={withSkipped(sentence)}
        name={name}
        action={{ label: <Trans>Undo</Trans>, onClick: notice.undo }}
        onDismiss={notice.dismiss}
        className={className}
      />
    );
  }
  const { subject } = notice;
  const sentence =
    subject.kind === "drafts"
      ? plural(subject.count, { one: "# document discarded.", other: "# documents discarded." })
      : subject.kind === "deletes"
        ? plural(subject.count, { one: "# item deleted.", other: "# items deleted." })
        : subject.kind === "deleted"
          ? (name: string) => t`${name} deleted.`
          : subject.kind === "change"
            ? t`Change discarded.`
            : (name: string) => t`${name} discarded.`;
  return (
    <ActionNotice
      data-command-notice="discarded"
      sentence={withSkipped(sentence)}
      name={"name" in subject ? subject.name : null}
      action={{
        label: <Trans>Undo</Trans>,
        onClick: () => void notice.undo(),
        pending: notice.status === "undoing",
      }}
      onDismiss={notice.dismiss}
      className={className}
    />
  );
}

type DraftNoticeWords = {
  held: (id: string) => boolean;
  word: (id: string) => ReactNode;
};

const focused = new Set<number>();
const takeOnce = (id: number) => !focused.has(id) && Boolean(focused.add(id));

export function useDraftNoticeWords(notice: DraftNotice | null): DraftNoticeWords {
  useLingui();
  const trees = useProjectTrees(notice?.projectId ?? "");
  if (!notice || notice.kind === "restored") return { held: () => false, word: () => null };
  if (notice.kind === "applied") {
    const visible = notice.wholeDraft ? notice.documents.slice(0, 1) : notice.documents;
    const documentOf = (id: string) => visible.find((each) => each.documentId === id);
    return {
      held: (id) => documentOf(id) !== undefined,
      word: (id) => {
        const first = documentOf(id);
        if (!first) return null;
        const uri = trees.find(id)?.file.uri;
        const name = uri ? documentDisplayName(uri) : first.name;
        return (
          <RowWord
            label={t`Undo applying ${name}`}
            word={<Trans>Undo</Trans>}
            sentence={t`Applied`}
            onAction={notice.undo}
            focus={{ take: () => takeOnce(notice.id) }}
          />
        );
      },
    };
  }
  const took = (id: string) => notice.documentIds.includes(id);
  const { subject } = notice;
  const count = "count" in subject ? subject.count : 1;
  const name = "name" in subject ? subject.name : "";
  return {
    held: took,
    word: (id) => {
      if (!took(id)) return null;
      return (
        <RowWord
          word={<Trans>Undo</Trans>}
          label={count > 1 ? t`Undo discard of ${count} changes` : t`Undo discard of ${name}`}
          sentence={t`Discarded`}
          pending={notice.status === "undoing"}
          onAction={() => void notice.undo()}
        />
      );
    },
  };
}

export const noticeAction = (container: HTMLElement) =>
  container.querySelector<HTMLElement>("[data-command-notice] [data-row-word]:not(:disabled)") ??
  container.querySelector<HTMLElement>("[data-command-notice] button:not(:disabled)");
