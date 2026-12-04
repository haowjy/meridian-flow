import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Folder, Link2 } from "lucide-react";
import { useMemo, useState } from "react";
import {
  useAccountEpochSignal,
  useAccountId,
  useTreeLists,
} from "@/client/account/account-context";
import { emptyTrash } from "@/client/api/projects-api";
import { projectQueryKeys } from "@/client/query/project-query-keys";
import { type TrashEntry, useDocumentTrash } from "@/client/query/useDocumentTrash";
import { useSpaceMounts } from "@/client/query/useSpaceMounts";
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
  const { personalMount } = useSpaceMounts(projectId);
  const client = useQueryClient();
  const accountId = useAccountId();
  const epoch = useAccountEpochSignal();
  const lists = useTreeLists();
  const [confirmed, setConfirmed] = useState<readonly TrashEntry[] | null>(null);
  const deletion = useMutation({
    mutationFn: async (entries: readonly TrashEntry[]) => {
      const project = lists.acquire({ kind: "project", projectId });
      const personal = personalMount
        ? lists.acquire({ kind: "project", projectId: personalMount.targetSpaceId })
        : null;
      const account = lists.acquire({ kind: "account", userId: accountId });
      try {
        // A local Restore must land before the server decides which entries to purge.
        const signal = AbortSignal.any([epoch, AbortSignal.timeout(10_000)]);
        const saved = await Promise.all([
          project.session.whenSaved(signal),
          ...(personal ? [personal.session.whenSaved(signal)] : []),
          account.session.whenSaved(signal),
        ]);
        if (saved.some((done) => !done)) throw new Error("The tree lists didn't sync");
        return await emptyTrash(
          projectId,
          { entries: entries.map(({ nodeId, deleteId }) => ({ nodeId, deleteId })) },
          epoch,
        );
      } finally {
        project.release();
        personal?.release();
        account.release();
      }
    },
    onError(detail) {
      if (!epoch.aborted)
        notifyFailure({ key: `trash:${projectId}`, title: t`Couldn't delete Trash items`, detail });
    },
    onSuccess({ failed }) {
      if (failed > 0 && !epoch.aborted) {
        notifyFailure({ key: `trash:${projectId}`, title: t`Couldn't delete some Trash items` });
      }
    },
    onSettled() {
      if (!epoch.aborted)
        return client.invalidateQueries({ queryKey: projectQueryKeys.trash(projectId) });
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
  const notices = useTreeNoticeWords(projectId, place, {
    personalSpaceId: personalMount?.targetSpaceId ?? null,
  });
  const entries = listed ?? [];
  const purged = new Set(deletion.data?.purgedNodeIds);
  const purging = new Map(
    (deletion.variables ?? [])
      .filter(({ nodeId }) => deletion.isPending || purged.has(nodeId))
      .map(({ nodeId, deleteId }) => [nodeId, deleteId]),
  );
  const rows = withGone(
    entries,
    trashKey,
    restored.filter(({ key }) => notices.restored(key)),
  ).map((item) =>
    !item.gone && purging.get(item.key) === item.row.deleteId ? { ...item, gone: true } : item,
  );
  const eligible = rows.flatMap(({ row, gone }) => (gone || isHeld(row) ? [] : [row]));
  const confirmedCount = confirmed?.length ?? 0;
  return (
    <SourcePane
      label={t`Trash`}
      drop={drop}
      notice={notices.header}
      actions={
        eligible.length > 0 || confirmed || deletion.isPending ? (
          <Dialog
            open={confirmed !== null}
            onOpenChange={(open) => setConfirmed(open ? eligible : null)}
          >
            <DialogTrigger asChild>
              <Button
                variant="quiet"
                size="xs"
                disabled={deletion.isPending || eligible.length === 0}
              >
                {deletion.isPending ? <Trans>Deleting…</Trans> : <Trans>Delete all</Trans>}
              </Button>
            </DialogTrigger>
            <DialogContent showCloseButton={false}>
              <DialogHeader>
                <DialogTitle>
                  {plural(confirmedCount, {
                    one: "Permanently delete # item?",
                    other: "Permanently delete # items?",
                  })}
                </DialogTitle>
                <DialogDescription>
                  <Trans>This can't be undone.</Trans>{" "}
                  {confirmed?.some((entry) => entry.isPersonal || entry.scheme === "home") ? (
                    <Trans>
                      This includes items from Your files, which are shared across Spaces.
                    </Trans>
                  ) : null}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline">
                    <Trans>Cancel</Trans>
                  </Button>
                </DialogClose>
                <DialogClose asChild>
                  <Button
                    variant="destructive"
                    disabled={!confirmedCount}
                    onClick={() => confirmed && deletion.mutate(confirmed)}
                  >
                    <Trans>Delete permanently</Trans>
                  </Button>
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        ) : null
      }
    >
      {rows.length > 0 ? (
        <div className="px-2">
          {rows.map(({ row: entry, gone }) =>
            gone ? (
              <ListRow
                key={entry.nodeId}
                gone
                detail={deletedFrom(entry, trashLocation(entry))}
                icon={trashIcon(entry)}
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
                  if (entry.kind !== "document") return;
                  void trash.open(entry.nodeId);
                  onPicked?.();
                }}
                onRestore={(ids) =>
                  restore(
                    entries
                      .filter(({ nodeId }) => ids.includes(nodeId))
                      .map((each) => ({ ref: trashRef(each), name: each.name, list: each.list })),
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

function trashIcon(entry: TrashEntry) {
  if (entry.kind === "mount") return Link2;
  return entry.kind === "folder" ? Folder : fileKindIcon(entry.name);
}

const isHeld = (entry: TrashEntry) => entry.kept?.retention.kind === "held";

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
  const location = trashLocation(entry);
  const dragged = useMemo(() => trashDragEntry(entry), [entry]);
  const row = useEntryRow(dragged, { active, draggable: entry.kind !== "mount", source: "trash" });
  const menu = useEntryMenu(
    dragged,
    RESTORE,
    (_action, rows) => onRestore(rows ? rows.map(({ ref }) => ref.id) : [entry.nodeId]),
    entry.scheme === "home" ? "account" : "project",
  );
  return (
    <ListRow
      icon={trashIcon(entry)}
      title={entry.name}
      meta={entry.kept ? relativeTime(entry.kept.removal.time, now) : undefined}
      detail={
        isHeld(entry) ? (
          <span title={deletedFrom(entry, location)}>{t`Held by pending Work changes`}</span>
        ) : (
          <span title={location}>{deletedFrom(entry, location)}</span>
        )
      }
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

function trashLocation(entry: Pick<TrashEntry, "scheme" | "isPersonal" | "folders">): string {
  if (entry.isPersonal) {
    return [t`Your files`, ...entry.folders.filter(Boolean)].join(" / ");
  }
  return schemeLocation(entry.scheme, entry.folders);
}

function deletedFrom(entry: TrashEntry, location: string): string {
  if (entry.documents === 0) return t`Deleted from ${location}`;
  return plural(entry.documents, {
    one: `# document, deleted from ${location}`,
    other: `# documents, deleted from ${location}`,
  });
}
