import { descendantsOf, type TreeProjection } from "@meridian/project-tree";
import {
  type DraftNotices,
  deleteNoticeKey,
  type NoticeSurface,
} from "@/client/draft-commands/draft-notices";
import type { ContextRemovalCoordinator } from "@/client/project-shell/context-removal-coordinator";
import type { DeleteStep } from "@/core/project-tree/tree-undo";
import { revealPlaced } from "../tree-reveal";
import type { EntryRef } from "./entry";
import type { EntryActions } from "./entry-actions";
import { moveRows } from "./execute-move";
import type { ReadyMove } from "./move-plan";
import { type EntrySelection, leaveSelections } from "./selection";

export type EntryContext = {
  projectId: string;
  actions: EntryActions;
  removal?: Pick<ContextRemovalCoordinator, "beginOwnRemoval"> | null;
  notice?: { notices: DraftNotices; at: "tree" | "main" } | null;
};

export function runMove(
  context: EntryContext,
  move: ReadyMove,
  selection: EntrySelection | null,
): void {
  const moved = moveRows(move, context.actions);
  if (moved.length > 0) revealPlaced(move.to.parentId, moved, selection);
}

export function ownRemovals(projection: TreeProjection | null, entry: EntryRef): string[] {
  if (entry.kind === "file" || !projection) return [entry.id];
  return descendantsOf(projection, entry.id).filter(
    (id) => projection.nodes.get(id)?.kind !== "folder",
  );
}

export async function runDelete(
  context: Omit<EntryContext, "actions">,
  requested: readonly (EntryRef & { name: string; actions: EntryActions })[],
): Promise<void> {
  const { projectId, removal } = context;
  const held = requested.map((entry) => ({ entry, ...entry.actions.holding(entry.id) }));
  const entries = held.filter(({ entry, replay }) => {
    if (!replay) return true;
    return !held.some(
      (other) =>
        other.entry.kind === "folder" &&
        other.entry.id !== entry.id &&
        descendantsOf(replay, other.entry.id).includes(entry.id),
    );
  });
  const covered = entries.map(({ entry, replay }) => ownRemovals(replay, entry));
  leaveSelections([
    ...requested,
    ...entries.flatMap(({ entry, replay }) =>
      entry.kind === "folder" && replay
        ? descendantsOf(replay, entry.id).map((id) => ({
            kind: replay.nodes.get(id)?.kind === "folder" ? ("folder" as const) : ("file" as const),
            id,
          }))
        : [],
    ),
  ]);
  let shown: number | null = null;
  const leaving =
    removal?.beginOwnRemoval(projectId, covered.flat(), (landing) => {
      if (shown !== null)
        context.notice?.notices.landed(deleteNoticeKey(projectId), shown, landing);
    }) ?? null;
  const taken: { list: EntryActions["project"]; step: DeleteStep; names: string[] }[] = [];
  for (const list of new Set(entries.map((item) => item.list))) {
    const mine = entries.filter((item) => item.list === list);
    const step = list.remove(mine.map(({ entry }) => entry.id));
    taken.push({ list, step, names: mine.map(({ entry }) => entry.name) });
  }
  if (context.notice && taken.length > 0 && (leaving || context.notice.at === "main"))
    shown = showDeleteNotice(context.notice, projectId, taken, leaving, covered.flat()[0] ?? "");
}

function showDeleteNotice(
  { notices }: NonNullable<EntryContext["notice"]>,
  projectId: string,
  taken: readonly { list: EntryActions["project"]; step: DeleteStep; names: string[] }[],
  leaving: string | null,
  documentId: string,
): number | null {
  const names = taken.flatMap((each) => each.names);
  const surface: NoticeSurface = leaving
    ? { kind: "page", documentId: leaving, draftId: null }
    : { kind: "landing" };
  let id: number | null = null;
  const standing = new Set(taken.map(({ step }) => step));
  for (const { step } of taken) {
    const leave = () => {
      if (!standing.delete(step) || standing.size > 0 || id === null) return;
      notices.end(deleteNoticeKey(projectId), id);
    };
    step.ended = leave;
    step.rested = leave;
  }
  id = notices.showDiscard({
    projectId,
    draftId: deleteNoticeKey(projectId),
    surface,
    scope: "deleted",
    name: names[0] ?? "",
    count: names.length,
    documentIds: [leaving ?? documentId],
    undo: async () => {
      await Promise.all(taken.map(({ list, step }) => list.undo(step)));
      return true;
    },
  });
  return id;
}
