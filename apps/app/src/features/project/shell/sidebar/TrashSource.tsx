import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  COMMENT_FOLDER,
  isReservedCommentPath,
  PERSONAL_SPACE_ALIAS,
} from "@meridian/contracts/address";
import { entryTitle, readSegment } from "@meridian/contracts/protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Folder, Link2, MessageSquare } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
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
import { commentFileLabel } from "@/components/comments/comment-file-label";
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
import { formatElapsed } from "@/lib/relative-time";
import { useEntryMenu } from "../../context/ContextEntryActions";
import { fileKindIcon } from "../../context/context-file-icon";
import { mountLabel, schemeLocation } from "../../context/context-schemes";
import { useDocumentTrashRestore } from "../../context/DocumentTrashRestoreProvider";
import { entryKey, trashDragEntry, trashRef } from "../../context/entry-drag/entry";
import {
  type SelectionSource,
  useOptionalEntrySelection,
} from "../../context/entry-drag/selection";
import { useEntryRow } from "../../context/entry-drag/use-entry-row";
import { type SourceDrop, SourcePane } from "./SourcePane";
import { useTrashTreeFeedback } from "./use-trash-tree-feedback";

export type TrashViewTarget = {
  shown: string | null | undefined;
  open: (documentId: string) => void;
};

export function TrashSource({
  projectId,
  trash,
  onPicked,
  drop,
}: {
  projectId: string;
  trash: TrashViewTarget;
  onPicked?: () => void;
  drop?: SourceDrop;
}) {
  const query = useDocumentTrash(projectId);
  const { personal: personalState } = useSpaceMounts(projectId);
  const personalMount = personalState?.state === "attached" ? personalState.mount : null;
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
          project.ready.then((session) => session?.whenSaved(signal) ?? false),
          ...(personal
            ? [personal.ready.then((session) => session?.whenSaved(signal) ?? false)]
            : []),
          account.ready.then((session) => session?.whenSaved(signal) ?? false),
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
  const { restore } = useDocumentTrashRestore();
  const now = useClock(60_000);
  const notices = useTrashTreeFeedback(projectId, personalMount?.targetSpaceId ?? null);
  const entries = query.data?.entries ?? [];
  const purged = new Set(deletion.data?.purgedNodeIds);
  const purging = new Map(
    (deletion.variables ?? [])
      .filter(({ nodeId }) => deletion.isPending || purged.has(nodeId))
      .map(({ nodeId, deleteId }) => [nodeId, deleteId]),
  );
  const registerSource = useOptionalEntrySelection()?.registerSource;
  const selectionDataRef = useRef({ entries, shown: trash.shown, purging });
  selectionDataRef.current = { entries, shown: trash.shown, purging };
  useEffect(() => {
    if (!registerSource) return;
    const activeEntries = () =>
      selectionDataRef.current.entries.filter(
        (entry) => selectionDataRef.current.purging.get(entry.nodeId) !== entry.deleteId,
      );
    const find = (key: string) =>
      activeEntries().find((entry) => entryKey(trashRef(entry)) === key) ?? null;
    const source: SelectionSource = {
      order: () => activeEntries().map((entry) => entryKey(trashRef(entry))),
      entry(key) {
        const hit = find(key);
        if (!hit) return null;
        return {
          entry: trashDragEntry(hit),
          active: hit.nodeId === selectionDataRef.current.shown,
        };
      },
      grant(key) {
        const hit = find(key);
        if (!hit) return null;
        return {
          entry: trashDragEntry(hit),
          grants: ["restore"],
          list: hit.scheme === "home" ? "account" : "project",
        };
      },
      openKey() {
        const { shown } = selectionDataRef.current;
        if (!shown) return null;
        const hit = activeEntries().find((entry) => entry.nodeId === shown);
        return hit ? entryKey(trashRef(hit)) : null;
      },
    };
    return registerSource(source);
  }, [registerSource]);
  const eligible = entries.filter(
    (entry) => purging.get(entry.nodeId) !== entry.deleteId && !isHeld(entry),
  );
  const confirmedCount = confirmed?.length ?? 0;
  return (
    <SourcePane
      label={t`Trash`}
      drop={drop}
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
            <DialogContent size="compact" showCloseButton={false}>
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
                  <Button variant="quiet">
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
      {entries.length > 0 ? (
        <div className="px-2">
          {entries.map((entry) =>
            purging.get(entry.nodeId) === entry.deleteId ? (
              <ListRow
                key={entry.nodeId}
                gone
                icon={trashIcon(entry)}
                title={trashTitle(entry)}
                notice={notices.word(entry.nodeId)}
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
                  if (entry.kind !== "document" || isCommentTrashEntry(entry)) return;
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
      ) : entries.length > 0 ? null : query.isPending ? (
        <div className="px-2">
          <ListLine iconSlot status>
            <Trans>Loading Trash…</Trans>
          </ListLine>
        </div>
      ) : (
        <div className="px-2">
          <ListLine iconSlot>
            <Trans>Trash is empty.</Trans>
          </ListLine>
        </div>
      )}
    </SourcePane>
  );
}

function isCommentTrashEntry(entry: Pick<TrashEntry, "folders" | "name">): boolean {
  return isReservedCommentPath([...entry.folders, entry.name].join("/"));
}

function trashTitle(entry: Pick<TrashEntry, "kind" | "folders" | "name" | "filetype">): string {
  if (!isCommentTrashEntry(entry)) return entryTitle(entry);
  if (entry.kind === "folder") return t`Comments`;
  return commentFileLabel(entry.name);
}

function trashIcon(entry: TrashEntry) {
  if (isCommentTrashEntry(entry)) return MessageSquare;
  if (entry.kind === "mount") return Link2;
  return entry.kind === "folder" ? Folder : fileKindIcon(entry);
}

const isHeld = (entry: TrashEntry) => entry.kept?.retention.kind === "held";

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
  notices: ReturnType<typeof useTrashTreeFeedback>;
  onOpen: () => void;
  onRestore: (nodeIds: readonly string[]) => void;
}) {
  const comment = isCommentTrashEntry(entry);
  const location = trashLocation(entry);
  const dragged = useMemo(() => trashDragEntry(entry), [entry]);
  const row = useEntryRow(dragged, {
    draggable: !comment && entry.kind !== "mount",
    source: "trash",
  });
  const menu = useEntryMenu(dragged, RESTORE, (_action, rows) =>
    onRestore(rows ? rows.map(({ ref }) => ref.id) : [entry.nodeId]),
  );
  return (
    <ListRow
      icon={trashIcon(entry)}
      title={trashTitle(entry)}
      meta={entry.kept ? formatElapsed(entry.kept.removal.time, now) : undefined}
      detail={isHeld(entry) ? t`Held by pending Work changes` : undefined}
      tooltip={
        isHeld(entry)
          ? `${t`Held by pending Work changes`} — ${deletedFrom(entry, location)}`
          : deletedFrom(entry, location)
      }
      onOpen={comment ? undefined : onOpen}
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
  const folders = entry.folders.filter(
    (folder) => Boolean(folder) && readSegment(folder).name !== COMMENT_FOLDER,
  );
  if (entry.isPersonal) {
    return [mountLabel(PERSONAL_SPACE_ALIAS), ...folders].filter(Boolean).join(" / ");
  }
  return schemeLocation(entry.scheme, folders);
}

function deletedFrom(entry: TrashEntry, location: string): string {
  if (entry.documents === 0) return t`Deleted from ${location}`;
  return plural(entry.documents, {
    one: `# document, deleted from ${location}`,
    other: `# documents, deleted from ${location}`,
  });
}
