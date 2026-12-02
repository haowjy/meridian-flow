import { t } from "@lingui/core/macro";
import { Plural, Trans } from "@lingui/react/macro";
import type { OutputTargetSummary } from "@meridian/contracts/outputs";
import type { SpaceMountSummary } from "@meridian/contracts/protocol";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderSymlink,
  Minus,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useProjectTreeViews } from "@/client/query/useProjectTree";
import { useSpaceMounts } from "@/client/query/useSpaceMounts";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { ListLine } from "@/components/ui/list-row";
import { role } from "@/components/ui/roles";
import { type TreeEntry, type TreeView, withoutSystemPaths } from "@/core/project-tree/tree-view";
import { cn } from "@/lib/utils";

const SPACE_SCHEMES = ["space"] as const;

type CheckState = "checked" | "indeterminate" | "unchecked";

function hasSelectedDescendant(
  tree: TreeView,
  dirId: string,
  selected: ReadonlySet<string>,
): boolean {
  for (const child of tree.children(dirId)) {
    if (selected.has(child.entryId)) return true;
    if (child.kind === "dir" && hasSelectedDescendant(tree, child.entryId, selected)) return true;
  }
  return false;
}

function isIncludedByAncestor(
  tree: TreeView,
  entryId: string,
  selected: ReadonlySet<string>,
): boolean {
  let current = tree.entry(entryId);
  while (current?.parentId && current.parentId !== tree.root.entryId) {
    if (selected.has(current.parentId)) return true;
    current = tree.entry(current.parentId);
  }
  return false;
}

function toggleNodeSelection(
  tree: TreeView,
  entryId: string,
  selected: ReadonlySet<string>,
): string[] {
  const next = new Set(selected);
  const direct = next.has(entryId);
  const inherited = isIncludedByAncestor(tree, entryId, next);

  if (direct) {
    next.delete(entryId);
    return [...next];
  }

  if (inherited) {
    // Walk up from entryId to the selected ancestor, expanding each level to remaining siblings.
    const chain: TreeEntry[] = [];
    let cursor = tree.entry(entryId);
    while (cursor) {
      chain.push(cursor);
      if (next.has(cursor.entryId)) break;
      if (!cursor.parentId || cursor.parentId === tree.root.entryId) break;
      cursor = tree.entry(cursor.parentId);
    }
    const ancestor = chain.at(-1);
    if (ancestor && next.has(ancestor.entryId)) {
      next.delete(ancestor.entryId);
      for (let i = chain.length - 1; i >= 1; i -= 1) {
        const parent = chain[i];
        const excludedChild = chain[i - 1];
        for (const sibling of tree.children(parent.entryId)) {
          if (sibling.entryId !== excludedChild.entryId) {
            next.add(sibling.entryId);
          }
        }
      }
    }
    return [...next];
  }

  // Checking this node: remove any already-selected descendants so folder selection stays canonical.
  const entry = tree.entry(entryId);
  if (entry?.kind === "dir") {
    for (const desc of tree.descendants(entryId)) {
      next.delete(desc);
    }
  }
  next.add(entryId);
  return [...next];
}

function CheckboxGlyph({ state }: { state: CheckState }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded border transition-colors",
        state === "unchecked"
          ? "border-border bg-background"
          : "border-primary bg-primary text-primary-foreground",
      )}
    >
      {state === "checked" ? <Check className="size-3" /> : null}
      {state === "indeterminate" ? <Minus className="size-3" /> : null}
    </span>
  );
}

export function OutputContentTab({
  projectId,
  output,
  canEdit,
  draftNodeIds,
  isDirty,
  isSaving,
  onChangeNodeIds,
  onSave,
}: {
  projectId: string;
  output: OutputTargetSummary;
  canEdit: boolean;
  draftNodeIds: readonly string[];
  isDirty: boolean;
  isSaving: boolean;
  onChangeNodeIds: (next: string[]) => void;
  onSave: () => void;
}) {
  const trees = useProjectTreeViews(projectId, SPACE_SCHEMES, {});
  const {
    mounts,
    isLoading: mountsLoading,
    isError: mountsError,
    refetch: refetchMounts,
  } = useSpaceMounts(projectId);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

  const spaceTree = useMemo(
    () => (trees.space.tree ? withoutSystemPaths(trees.space.tree) : null),
    [trees.space.tree],
  );

  const selectedSet = useMemo(() => new Set(draftNodeIds), [draftNodeIds]);

  const mountIds = useMemo(() => new Set(mounts.map((mount) => mount.nodeId)), [mounts]);

  // Stored node IDs that no longer exist in the visible tree or attached mounts (e.g. detached mount or trashed doc).
  const missingNodeIds = useMemo(() => {
    if (!spaceTree || !trees.space.isComplete || mountsLoading) return [];
    return draftNodeIds.filter((id) => !spaceTree.entry(id) && !mountIds.has(id));
  }, [spaceTree, trees.space.isComplete, mountsLoading, draftNodeIds, mountIds]);

  const toggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleMount = (mount: SpaceMountSummary) => {
    if (!canEdit) return;
    const next = new Set(selectedSet);
    if (next.has(mount.nodeId)) next.delete(mount.nodeId);
    else next.add(mount.nodeId);
    onChangeNodeIds([...next]);
  };

  const removeMissing = (nodeId: string) => {
    if (!canEdit) return;
    onChangeNodeIds(draftNodeIds.filter((id) => id !== nodeId));
  };

  const renderTreeNodes = (parentId: string, depth: number): React.ReactNode => {
    if (!spaceTree) return null;
    const children = spaceTree.children(parentId);
    return children.map((entry) => {
      const direct = selectedSet.has(entry.entryId);
      const inherited = isIncludedByAncestor(spaceTree, entry.entryId, selectedSet);
      const state: CheckState =
        direct || inherited
          ? "checked"
          : entry.kind === "dir" && hasSelectedDescendant(spaceTree, entry.entryId, selectedSet)
            ? "indeterminate"
            : "unchecked";
      const isDir = entry.kind === "dir";
      const isOpen = expanded.has(entry.entryId);
      const hasChildren = isDir && spaceTree.children(entry.entryId).length > 0;

      return (
        <div key={entry.entryId}>
          <div
            className="flex min-h-8 items-center gap-1.5 rounded-md pr-2 transition-colors hover:bg-ink-fill"
            style={{ paddingLeft: `${8 + depth * 18}px` }}
          >
            {isDir ? (
              <button
                type="button"
                onClick={() => toggleExpand(entry.entryId)}
                aria-label={isOpen ? t`Collapse ${entry.name}` : t`Expand ${entry.name}`}
                className="focus-ring flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
              >
                {hasChildren ? (
                  isOpen ? (
                    <ChevronDown className="size-3.5" aria-hidden />
                  ) : (
                    <ChevronRight className="size-3.5" aria-hidden />
                  )
                ) : (
                  <span className="size-3.5" />
                )}
              </button>
            ) : (
              <span className="size-5 shrink-0" />
            )}
            <button
              type="button"
              aria-pressed={state === "indeterminate" ? "mixed" : state === "checked"}
              disabled={!canEdit}
              onClick={() => {
                if (!canEdit) return;
                onChangeNodeIds(toggleNodeSelection(spaceTree, entry.entryId, selectedSet));
              }}
              className={cn(
                "focus-ring flex min-w-0 flex-1 items-center gap-2 py-1 text-left text-sm text-foreground",
                !canEdit && "cursor-default",
              )}
            >
              <CheckboxGlyph state={state} />
              {isDir ? (
                <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              ) : (
                <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span className="truncate">{entry.name}</span>
            </button>
          </div>
          {isDir && isOpen ? renderTreeNodes(entry.entryId, depth + 1) : null}
        </div>
      );
    });
  };

  const rootChildren = spaceTree ? spaceTree.children(spaceTree.root.entryId) : [];
  const isEmpty = spaceTree !== null && rootChildren.length === 0 && mounts.length === 0;

  return (
    <div className="flex flex-col gap-4">
      {missingNodeIds.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning-tint p-3">
          <div className="flex items-center gap-2 text-xs font-medium text-warning-ink">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
            <Trans>Unavailable items in selection</Trans>
          </div>
          <div className="flex flex-col gap-1.5">
            {missingNodeIds.map((nodeId) => (
              <div
                key={nodeId}
                className="flex items-center justify-between gap-2 rounded bg-background/80 px-2.5 py-1.5 text-xs"
              >
                <span className="min-w-0 truncate font-mono text-muted-foreground">{nodeId}</span>
                {canEdit ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="quiet"
                    onClick={() => removeMissing(nodeId)}
                  >
                    <Trans>Remove</Trans>
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {trees.space.isError ? (
        <InlineErrorRow message={t`Couldn't load space files.`} />
      ) : mountsError ? (
        <InlineErrorRow
          message={t`Couldn't load attached spaces.`}
          onRetry={() => void refetchMounts()}
        />
      ) : !spaceTree ? (
        <ListLine status>
          <Trans>Loading files…</Trans>
        </ListLine>
      ) : isEmpty ? (
        <ListLine>
          <Trans>No files in this space yet.</Trans>
        </ListLine>
      ) : (
        <div
          role="tree"
          aria-label={t`Included content`}
          className="flex flex-col gap-0.5 rounded-lg border border-border-subtle bg-background p-2"
        >
          {renderTreeNodes(spaceTree.root.entryId, 0)}
          {mounts.map((mount) => {
            const checked = selectedSet.has(mount.nodeId);
            return (
              <div
                key={mount.nodeId}
                className="flex min-h-8 items-center gap-1.5 rounded-md px-2 transition-colors hover:bg-ink-fill"
              >
                <span className="size-5 shrink-0" />
                <button
                  type="button"
                  aria-pressed={checked}
                  disabled={!canEdit}
                  onClick={() => toggleMount(mount)}
                  className={cn(
                    "focus-ring flex min-w-0 flex-1 items-center gap-2 py-1 text-left text-sm text-foreground",
                    !canEdit && "cursor-default",
                  )}
                >
                  <CheckboxGlyph state={checked ? "checked" : "unchecked"} />
                  <FolderSymlink className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{mount.targetName}</span>
                  <Chip kind="label" className="ml-auto shrink-0">
                    <Trans>Attached space</Trans>
                  </Chip>
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-3">
        <span className={role.rowSecondary}>
          <Plural
            value={draftNodeIds.length}
            _0="No items selected"
            one="# item selected"
            other="# items selected"
          />
          {!canEdit && output.publishedSnapshotId === null ? null : null}
        </span>
        {canEdit ? (
          <Button type="button" size="sm" disabled={!isDirty || isSaving} onClick={onSave}>
            {isSaving ? <Trans>Saving…</Trans> : <Trans>Save selection</Trans>}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
