import { t } from "@lingui/core/macro";
import { Plural } from "@lingui/react/macro";
import { useRef, useState } from "react";
import type { ReviewFileTarget } from "@/client/query/work-draft-files";
import { FoldToggle } from "@/components/ui/fold-toggle";
import { DraftNoticeLine, noticeAction } from "@/features/draft-review/CommandNotice";
import { DraftFileRow } from "@/features/draft-review/DraftFileRow";
import { DraftFolderRow } from "@/features/draft-review/DraftFolderRow";
import { ReviewActions } from "@/features/draft-review/ReviewActions";
import { type ChangeGroup, groupFiles } from "@/features/draft-review/tree-groups";
import { hasApply } from "@/features/draft-review/tree-line";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import { useFocusSuccession } from "@/lib/focus-follow";
import type { DraftDockModel } from "./useDraftDock";

type DockItem = { key: string } & (
  | { kind: "folder"; group: ChangeGroup<ReviewFileTarget>; depth: number }
  | { kind: "file"; file: ReviewFileTarget; depth: number }
);

function flattenGroups(
  groups: readonly ChangeGroup<ReviewFileTarget>[],
  folded: ReadonlySet<string>,
  depth = 0,
): DockItem[] {
  const items: DockItem[] = [];
  for (const group of groups) {
    if (group.folder) {
      items.push({ key: `folder:${group.folder.id}`, kind: "folder", group, depth });
      if (folded.has(group.folder.id)) continue;
    }
    const childDepth = group.folder ? depth + 1 : depth;
    for (const file of group.files) {
      items.push({ key: file.documentId, kind: "file", file, depth: childDepth });
    }
    items.push(...flattenGroups(group.inner, folded, childDepth));
  }
  return items;
}

export function DraftDock({ dock }: { dock: DraftDockModel }) {
  const [expanded, setExpanded] = useState(false);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const touch = useCoarsePointer();

  const root = useRef<HTMLDivElement>(null);
  useFocusSuccession(root, dock.mounted, noticeAction);
  const count = dock.totalCount;
  if (!dock.mounted) return null;

  const toggleFolder = (folderId: string) =>
    setFolded((current) => {
      const next = new Set(current);
      if (!next.delete(folderId)) next.add(folderId);
      return next;
    });
  const items = expanded && count > 0 ? flattenGroups(dock.groups, folded) : [];

  return (
    <div
      ref={root}
      className="@container/dock -mb-3 rounded-t-lg bg-review pb-3"
      data-draft-dock="settled"
    >
      {dock.notice ? (
        <DraftNoticeLine
          notice={dock.notice}
          className={count > 0 ? "border-b border-border-subtle" : undefined}
        />
      ) : null}
      {count > 0 ? (
        // biome-ignore lint/a11y/useKeyWithClickEvents: the FoldToggle inside is the keyboard toggle; the row's click is a mouse convenience.
        // biome-ignore lint/a11y/noStaticElementInteractions: same: a mouse convenience over the FoldToggle.
        <div
          onClick={() => setExpanded((value) => !value)}
          className="flex cursor-pointer items-center gap-x-[var(--chat-space-inline)] min-h-(--strip-row) py-1 pr-2 pl-[var(--chat-card-pad-x)] text-xs text-foreground @max-[25rem]/dock:gap-x-1 @max-[25rem]/dock:pl-1"
        >
          <FoldToggle
            open={expanded}
            onToggle={(event) => {
              event.stopPropagation();
              setExpanded((value) => !value);
            }}
            inline
            className="coarse:min-h-11 min-w-0 flex-1"
          >
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-jade-text" />
            {dock.files.length > 0 && dock.folderCount === 0 ? (
              <>
                <span className="min-w-0 truncate text-foreground @max-[17.5rem]/dock:sr-only">
                  <Plural
                    value={dock.files.length}
                    one="# document changed"
                    other="# documents changed"
                  />
                </span>
                <span
                  aria-hidden
                  className="hidden min-w-0 truncate text-foreground @max-[17.5rem]/dock:inline @max-[14rem]/dock:hidden"
                >
                  <Plural value={count} one="# change" other="# changes" />
                </span>
              </>
            ) : dock.files.length === 0 && dock.folderCount > 0 ? (
              <>
                <span className="min-w-0 truncate text-foreground @max-[17.5rem]/dock:sr-only">
                  <Plural
                    value={dock.folderCount}
                    one="# folder changed"
                    other="# folders changed"
                  />
                </span>
                <span
                  aria-hidden
                  className="hidden min-w-0 truncate text-foreground @max-[17.5rem]/dock:inline @max-[14rem]/dock:hidden"
                >
                  <Plural value={count} one="# change" other="# changes" />
                </span>
              </>
            ) : (
              <span className="min-w-0 truncate text-foreground @max-[14rem]/dock:sr-only">
                <Plural value={count} one="# change" other="# changes" />
              </span>
            )}
            <span
              aria-hidden
              className="hidden min-w-0 truncate font-medium text-foreground tabular-nums @max-[14rem]/dock:inline"
            >
              {count}
            </span>
          </FoldToggle>
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: Stops the verb buttons from also toggling this row. */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: As above. */}
          <div
            className="ml-auto flex max-w-full shrink-0 items-center justify-end"
            onClick={(event) => event.stopPropagation()}
          >
            {dock.canDiscard || dock.canApply ? (
              <ReviewActions
                scope="document"
                labels={{
                  apply: t`Apply this chat's draft`,
                  discard: t`Discard this chat's draft`,
                }}
                density="full"
                disabled={!dock.canCommand}
                onDiscard={dock.canDiscard ? dock.discard : undefined}
                onApply={dock.canApply ? dock.apply : undefined}
              />
            ) : null}
          </div>
        </div>
      ) : null}
      {expanded && items.length > 0 ? (
        <ul className={"app-scroll max-h-[min(40svh,20rem)] px-1"}>
          {items.map((item) => {
            if (item.kind === "folder") {
              const folder = item.group.folder;
              if (!folder) return null;
              return (
                <DraftFolderRow
                  key={item.key}
                  folder={folder}
                  depth={item.depth}
                  open={!folded.has(folder.id)}
                  onToggle={() => toggleFolder(folder.id)}
                  files={groupFiles(item.group)}
                />
              );
            }
            return (
              <DraftFileRow
                key={item.key}
                projectId={dock.projectId}
                draftId={dock.draftId}
                file={item.file}
                depth={item.depth}
                fault={dock.tree?.faults.get(item.file.documentId) ?? null}
                active={false}
                canApply={item.file.canApply && hasApply(item.file.item)}
                canDiscard={item.file.canDiscard}
                controller={dock.controller}
                touch={touch}
              />
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
