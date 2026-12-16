import { plural, t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { Trans } from "@lingui/react/macro";
import { useCallback, useSyncExternalStore } from "react";
import {
  useDraftCommandOwner,
  useOptionalDraftCommandOwner,
} from "@/client/account/account-context";
import type { DraftNotice, NoticeSurface } from "@/client/draft-commands/draft-notices";
import { ActionNotice } from "@/components/app/ActionNotice";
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

export function useSurfaceNotice(
  keys: readonly string[],
  kind: NoticeSurface["kind"],
): DraftNotice | null {
  const notices = useOptionalDraftCommandOwner()?.notices;
  return useSyncExternalStore(
    notices?.subscribe ?? noSubscription,
    () => {
      for (const key of keys) {
        const notice = notices?.get(key);
        if (notice?.surface.kind === kind) return notice;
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

export function useRemovingNotice(documentId: string | null): DraftNotice | null {
  const { notices } = useDraftCommandOwner();
  return useSyncExternalStore(
    notices.subscribe,
    () => (documentId ? notices.removing(documentId) : null),
    () => null,
  );
}

type DraftNoticeLineProps = {
  notice: DraftNotice;
  className?: string;
  showUndo?: boolean;
};

export function DraftNoticeLine(props: DraftNoticeLineProps) {
  const { dismiss } = props.notice;
  const bind = useCallback(
    (line: HTMLDivElement | null) => {
      const surface = line?.closest("[data-command-surface], [data-paint-frame]");
      if (!line || !surface) return;
      const acted = (event: Event) => {
        const target = event.target;
        if (!(target instanceof Element) || line.contains(target)) return;
        if (
          event.type === "input" ||
          target.closest('button, a[href], input, select, textarea, [role="button"], [role="tab"]')
        )
          dismiss();
      };
      surface.addEventListener("click", acted, true);
      surface.addEventListener("input", acted, true);
      return () => {
        surface.removeEventListener("click", acted, true);
        surface.removeEventListener("input", acted, true);
      };
    },
    [dismiss],
  );
  return (
    <div ref={bind} className="contents">
      <DraftNoticeCopy {...props} />
    </div>
  );
}

function DraftNoticeCopy({ notice, className, showUndo = true }: DraftNoticeLineProps) {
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
    } else if (notice.surface.kind === "strip" || notice.surface.kind === "changes") {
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
        action={showUndo ? { label: <Trans>Undo</Trans>, onClick: notice.undo } : undefined}
        onDismiss={notice.dismiss}
        className={className}
      />
    );
  }
  if (notice.kind === "deleted") {
    return (
      <ActionNotice
        data-command-notice="deleted"
        sentence={
          notice.count === 1
            ? (name) => t`${name} deleted.`
            : plural(notice.count, { one: "# item deleted.", other: "# items deleted." })
        }
        name={notice.count === 1 ? notice.name : null}
        action={
          showUndo && notice.undo ? { label: <Trans>Undo</Trans>, onClick: notice.undo } : undefined
        }
        onDismiss={notice.dismiss}
        className={className}
      />
    );
  }
  const { subject } = notice;
  const sentence =
    subject.kind === "drafts"
      ? plural(subject.count, { one: "# document discarded.", other: "# documents discarded." })
      : subject.kind === "change"
        ? t`Change discarded.`
        : subject.kind === "draft-deleted"
          ? (name: string) => t`${name} deleted.`
          : (name: string) => t`${name} discarded.`;
  return (
    <ActionNotice
      data-command-notice="discarded"
      sentence={withSkipped(sentence)}
      name={"name" in subject ? subject.name : null}
      action={
        showUndo
          ? {
              label: <Trans>Undo</Trans>,
              onClick: () => void notice.undo(),
              pending: notice.status === "undoing",
            }
          : undefined
      }
      onDismiss={notice.dismiss}
      className={className}
    />
  );
}

export const noticeAction = (container: HTMLElement) =>
  container.querySelector<HTMLElement>("[data-command-notice] button:not(:disabled)");
