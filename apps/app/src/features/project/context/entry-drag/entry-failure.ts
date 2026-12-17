import { descendantsOf, type TreeProjection } from "@meridian/project-tree";
import {
  type DraftNotices,
  deleteNoticeKey,
  type NoticeSurface,
} from "@/client/draft-commands/draft-notices";
import type { ContextRemovalCoordinator } from "@/client/project-shell/context-removal-coordinator";
import type { SidebarSection } from "@/client/project-shell/store";
import type { TreeActions } from "@/core/project-tree/tree-actions";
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
  notice?: { notices: DraftNotices; at: "tree" | "main" | SidebarSection } | null;
};

export type DeleteHandle = {
  undo: () => void;
  onEnd: (callback: () => void) => void;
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

export function runDelete(
  context: Omit<EntryContext, "actions">,
  requested: readonly (EntryRef & { name: string; actions: EntryActions })[],
): DeleteHandle | null {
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
      if (shown !== null && (context.notice?.at === "tree" || context.notice?.at === "main"))
        context.notice.notices.landed(shown, landing);
    }) ?? null;
  const steps: { list: TreeActions; step: DeleteStep }[] = [];
  for (const list of new Set(entries.map((item) => item.list))) {
    const mine = entries.filter((item) => item.list === list);
    steps.push({ list, step: list.remove(mine.map(({ entry }) => entry.id)) });
  }
  if (context.notice && entries.length > 0 && (leaving || context.notice.at !== "tree"))
    shown = showDeleteNotice(
      context.notice,
      projectId,
      steps,
      entries.map(({ entry }) => entry.name),
      leaving,
      covered.flat()[0] ?? "",
    );
  if (entries.length === 0) return null;
  return {
    undo: () => {
      for (const { list, step } of steps) list.undoDelete(step);
    },
    onEnd: (callback) => {
      const standing = new Set(steps.map(({ step }) => step));
      for (const { step } of steps) {
        const prev = step.onEnd;
        step.onEnd = () => {
          prev?.();
          if (!standing.delete(step) || standing.size > 0) return;
          callback();
        };
      }
    },
  };
}

function showDeleteNotice(
  { notices, at }: NonNullable<EntryContext["notice"]>,
  projectId: string,
  steps: readonly { list: TreeActions; step: DeleteStep }[],
  names: readonly string[],
  leaving: string | null,
  documentId: string,
): number | null {
  const surface: NoticeSurface =
    at === "tree" || at === "main"
      ? leaving
        ? { kind: "page", documentId: leaving, draftId: null }
        : { kind: "landing" }
      : { kind: "sidebar", section: at };
  let id: number | null = null;
  const standing = new Set(steps.map(({ step }) => step));
  for (const { step } of steps) {
    step.onEnd = () => {
      if (!standing.delete(step) || standing.size > 0 || id === null) return;
      notices.end(id);
    };
  }
  id = notices.showDelete({
    projectId,
    draftId: deleteNoticeKey(projectId),
    surface,
    name: names[0] ?? "",
    count: names.length,
    undo: () => {
      for (const { list, step } of steps) list.undoDelete(step);
    },
    documentIds: [leaving ?? documentId],
  });
  return id;
}
