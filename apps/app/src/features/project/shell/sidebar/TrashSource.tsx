import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Folder } from "lucide-react";
import { useMemo } from "react";
import {
  useAccountEpochSignal,
  useAccountId,
  useOptionalTreeLists,
} from "@/client/account/account-context";
import { emptyTrash } from "@/client/api/projects-api";
import { projectQueryKeys } from "@/client/query/project-query-keys";
import { type TrashEntry, useDocumentTrash } from "@/client/query/useDocumentTrash";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { withGone } from "@/components/app/RowWord";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { useClock } from "@/hooks/use-clock";
import { useEntryMenu } from "../../context/ContextEntryActions";
import { fileKindIcon } from "../../context/context-file-icon";
import { schemeLocation } from "../../context/context-schemes";
import { useDocumentTrashRestore } from "../../context/DocumentTrashRestoreProvider";
import { trashDragEntry, trashRef } from "../../context/entry-drag/entry";
import { useEntryRow } from "../../context/entry-drag/use-entry-row";
import {
  type NoticePlace,
  type TreeNoticeWords,
  useTreeNoticeWords,
} from "../../context/use-tree-notice-words";
import { relativeTime } from "../../relative-time";
import { useTrashNavigation } from "../../routing/ProjectNavigationContext";
import { type SourceDrop, SourcePane } from "./SourcePane";

export function TrashSource({
  projectId,
  onPicked,
  drop,
}: {
  projectId: string;
  onPicked?: () => void;
  drop: SourceDrop;
}) {
  const query = useDocumentTrash(projectId);
  const client = useQueryClient();
  const accountId = useAccountId();
  const epoch = useAccountEpochSignal();
  const lists = useOptionalTreeLists();
  const deletion = useMutation({
    mutationFn: async () => {
      if (!lists) throw new Error("Trash requires the tree lists");
      const project = lists.acquire({ kind: "project", projectId });
      const account = lists.acquire({ kind: "account", userId: accountId });
      try {
        // A local Restore must land before the server decides which entries to purge.
        const signal = AbortSignal.any([epoch, AbortSignal.timeout(10_000)]);
        const saved = await Promise.all([
          project.session.whenSaved(signal),
          account.session.whenSaved(signal),
        ]);
        if (saved.some((done) => !done)) throw new Error("The tree lists didn't sync");
        return await emptyTrash(projectId, epoch);
      } finally {
        project.release();
        account.release();
      }
    },
    onError(detail) {
      if (!epoch.aborted)
        notifyFailure({ key: `trash:${projectId}`, title: t`Couldn't delete Trash items`, detail });
    },
    onSettled() {
      if (!epoch.aborted)
        void client.invalidateQueries({ queryKey: projectQueryKeys.trash(projectId) });
    },
  });
  const { restored, restore } = useDocumentTrashRestore();
  const trash = useTrashNavigation();
  const now = useClock(60_000);
  const listed = query.data?.entries;
  const place = useMemo<NoticePlace>(() => {
    const held = new Set([...(listed ?? []).map(trashKey), ...restored.map(({ key }) => key)]);
    return { holds: (node) => held.has(node), parent: () => null, open: () => true };
  }, [listed, restored]);
  const notices = useTreeNoticeWords(projectId, place);
  const entries = listed ?? [];
  const held = deletion.data?.held ?? 0;
  const rows = withGone(
    entries,
    trashKey,
    restored.filter(({ key }) => notices.restored(key)),
  );
  return (
    <SourcePane
      label={t`Trash`}
      drop={drop}
      notice={notices.header}
      actions={
        entries.length > 0 || deletion.isPending ? (
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="quiet" size="xs" disabled={deletion.isPending}>
                {deletion.isPending ? <Trans>Deleting…</Trans> : <Trans>Delete all</Trans>}
              </Button>
            </DialogTrigger>
            <DialogContent showCloseButton={false}>
              <DialogHeader>
                <DialogTitle>
                  <Trans>Delete all items in Trash?</Trans>
                </DialogTitle>
                <DialogDescription>
                  <Trans>This permanently deletes them and can't be undone.</Trans>{" "}
                  <Trans>
                    This includes deleted items from Your files, which are shared across projects.
                  </Trans>
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline">
                    <Trans>Cancel</Trans>
                  </Button>
                </DialogClose>
                <DialogClose asChild>
                  <Button variant="destructive" onClick={() => deletion.mutate()}>
                    <Trans>Delete all</Trans>
                  </Button>
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        ) : null
      }
    >
      {held > 0 ? (
        <div className="px-2">
          <ListLine status>
            {plural(held, {
              one: "Kept # item because of pending Work changes.",
              other: "Kept # items because of pending Work changes.",
            })}
          </ListLine>
        </div>
      ) : null}
      {rows.length > 0 ? (
        <div className="px-2">
          {rows.map(({ row: entry, gone }) =>
            gone ? (
              <ListRow
                key={entry.nodeId}
                gone
                detail={deletedFrom(entry, schemeLocation(entry.scheme, entry.folders))}
                icon={entry.kind === "folder" ? Folder : fileKindIcon(entry.name)}
                title={entry.name}
                notice={notices.word(entry.nodeId, true)}
              />
            ) : (
              <TrashRow
                key={entry.nodeId}
                entry={entry}
                now={now}
                active={entry.nodeId === trash.shown}
                notices={notices}
                onOpen={() => {
                  notices.end();
                  if (entry.kind === "folder") return;
                  void trash.open(entry.nodeId);
                  onPicked?.();
                }}
                onRestore={(ids) =>
                  restore(
                    entries
                      .filter(({ nodeId }) => ids.includes(nodeId))
                      .map((each) => ({ ref: trashRef(each), name: each.name })),
                  )
                }
              />
            ),
          )}
        </div>
      ) : null}
      {query.isError ? (
        <InlineErrorRow message={t`Couldn't load Trash.`} onRetry={() => void query.refetch()} />
      ) : rows.length > 0 ? null : (
        <div className="px-2">
          {query.isPending ? (
            <ListLine iconSlot status>
              <Trans>Loading Trash…</Trans>
            </ListLine>
          ) : (
            <ListLine iconSlot>
              <Trans>Nothing in the trash.</Trans>
            </ListLine>
          )}
        </div>
      )}
    </SourcePane>
  );
}

const trashKey = (entry: TrashEntry) => entry.nodeId;

function TrashRow({
  entry,
  now,
  active,
  notices,
  onOpen,
  onRestore,
}: {
  entry: TrashEntry;
  now: number;
  active: boolean;
  notices: TreeNoticeWords;
  onOpen: () => void;
  onRestore: (nodeIds: readonly string[]) => void;
}) {
  const location = schemeLocation(entry.scheme, entry.folders);
  const dragged = useMemo(() => trashDragEntry(entry), [entry]);
  const row = useEntryRow(dragged, { active, draggable: true, source: "trash" });
  const menu = useEntryMenu(
    dragged,
    RESTORE,
    (_action, rows) => onRestore(rows ? rows.map(({ ref }) => ref.id) : [entry.nodeId]),
    entry.scheme === "user" ? "account" : "project",
  );
  return (
    <ListRow
      icon={entry.kind === "folder" ? Folder : fileKindIcon(entry.name)}
      title={entry.name}
      meta={entry.kept ? relativeTime(entry.kept.removal.time, now) : undefined}
      detail={<span title={location}>{deletedFrom(entry, location)}</span>}
      onOpen={onOpen}
      current={active && "page"}
      selected={row.selected}
      controlProps={row.rowProps}
      menu={menu}
      revealActions
      notice={notices.word(entry.nodeId)}
    />
  );
}

const RESTORE = ["restore"] as const;

function deletedFrom(entry: TrashEntry, location: string): string {
  if (entry.documents === 0) return t`Deleted from ${location}`;
  return plural(entry.documents, {
    one: `# document, deleted from ${location}`,
    other: `# documents, deleted from ${location}`,
  });
}
