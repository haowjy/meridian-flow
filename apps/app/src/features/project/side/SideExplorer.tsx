import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { entrySegment } from "@meridian/contracts/protocol";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Fragment, type RefObject, useEffect, useRef } from "react";
import { useProject } from "@/client/query/useProjectList";
import { type DrillNode, useDrill } from "@/components/app/DrillInMenu";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { PickerSection } from "@/components/ui/picker";
import { useOnScreenChatScratchSource } from "../chat/use-chat-scratch-source";
import { useProjectMenuSource } from "../context/use-project-menu-source";

const NO_TRAIL: readonly DrillNode[] = [];

export type SideExplorerState = {
  scopeRef: RefObject<HTMLDivElement | null>;
  trail: readonly DrillNode[];
  folder: DrillNode | null;
  entries: ReturnType<typeof useDrill>["entries"];
  listState: "ready" | "loading" | "failed";
  enter: (node: DrillNode) => void;
  back: () => void;
  jumpAndFocus: (folderId: string | null) => void;
};

export function useSideExplorer({
  projectId,
  folderId,
  onNavigateFolder,
  editableOnly = true,
}: {
  projectId: string;
  /** Controlled folder id (`null` = root). Omit for uncontrolled local drill state (e.g. SidePicker popover). */
  folderId?: string | null;
  onNavigateFolder?: (folderId: string | null) => void;
  editableOnly?: boolean;
}): SideExplorerState {
  const project = useProject(projectId);
  const scratch = useOnScreenChatScratchSource(projectId);
  const { tree, loadState } = useProjectMenuSource({
    projectId,
    title: project?.title ?? "",
    scratch,
    own: null,
  });
  const { scopeRef, trail, folder, entries, enter, back, jump } = useDrill({
    tree,
    hereIds: [],
    openAt: NO_TRAIL,
    isDisabled: (node) => editableOnly && !node.folder && node.editable === false,
    rowSelector: "[data-list-item]:not(:disabled)",
  });
  const shownId = folder?.id ?? null;
  // Skip when the drill already shows it: jump clears the highlight on the folder just backed out of.
  useEffect(() => {
    if (folderId !== undefined && folderId !== shownId) jump(folderId);
  }, [folderId, shownId, jump]);
  const enterAndRecord = (node: DrillNode) => {
    enter(node);
    onNavigateFolder?.(node.id);
  };
  const backAndRecord = () => {
    const parentId = trail.length > 1 ? (trail[trail.length - 2]?.id ?? null) : null;
    back();
    onNavigateFolder?.(parentId);
  };
  const jumpAndFocus = (targetId: string | null) => {
    jump(targetId);
    onNavigateFolder?.(targetId);
    requestAnimationFrame(() => {
      scopeRef.current?.querySelector<HTMLElement>("[data-list-item]:not(:disabled)")?.focus();
    });
  };
  return {
    scopeRef,
    trail,
    folder,
    entries,
    listState: loadState(trail),
    enter: enterAndRecord,
    back: backAndRecord,
    jumpAndFocus,
  };
}

export function SideExplorerBreadcrumbs({
  explorer,
  showRoot = false,
}: {
  explorer: SideExplorerState;
  showRoot?: boolean;
}) {
  const { folder, trail, jumpAndFocus } = explorer;
  const navRef = useRef<HTMLElement>(null);
  const trailKey = trail.map((crumb) => crumb.id).join("/");
  useEffect(() => {
    const nav = navRef.current;
    if (nav && trailKey) nav.scrollLeft = nav.scrollWidth;
  }, [trailKey]);
  if (!folder && !showRoot) return null;
  const atRoot = trail.length === 0;
  return (
    <nav
      ref={navRef}
      aria-label={t`Folder path`}
      className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-xs text-muted-foreground"
    >
      {atRoot ? (
        <span className="shrink-0 px-1 py-0.5 font-medium text-foreground">/</span>
      ) : (
        <button
          type="button"
          aria-label={t`All files`}
          onClick={() => jumpAndFocus(null)}
          className="focus-ring shrink-0 rounded px-1 py-0.5 transition-colors hover:bg-ink-fill hover:text-foreground coarse:min-h-11 coarse:px-2"
        >
          /
        </button>
      )}
      {trail.map((crumb, index) => {
        const isLast = index === trail.length - 1;
        const crumbName = crumb.title ?? entrySegment(crumb.name, crumb.suffix);
        return (
          <Fragment key={crumb.id}>
            {index > 0 ? (
              <span aria-hidden className="shrink-0 text-muted-foreground/60">
                /
              </span>
            ) : null}
            {isLast ? (
              <span className="truncate px-1 py-0.5 font-medium text-foreground">{crumbName}</span>
            ) : (
              <button
                type="button"
                onClick={() => jumpAndFocus(crumb.id)}
                className="focus-ring shrink-0 rounded px-1 py-0.5 transition-colors hover:bg-ink-fill hover:text-foreground coarse:min-h-11 coarse:px-2"
              >
                {crumbName}
              </button>
            )}
          </Fragment>
        );
      })}
    </nav>
  );
}

export function SideExplorerHeader({ explorer }: { explorer: SideExplorerState }) {
  const { folder, back } = explorer;
  if (!folder) return null;
  return (
    <div className="-mx-1.5 -mt-1.5 flex shrink-0 items-center gap-0.5 border-b border-border-subtle px-1.5 py-1">
      <IconButton
        size="sm"
        variant="ghost"
        label={t`Back from ${folder.title ?? entrySegment(folder.name, folder.suffix)}`}
        onClick={back}
        className="size-6 shrink-0 text-muted-foreground"
      >
        <ChevronLeft aria-hidden className="size-4" />
      </IconButton>
      <SideExplorerBreadcrumbs explorer={explorer} />
    </div>
  );
}

export function SideExplorerList({
  explorer,
  current,
  onPick,
  label,
}: {
  explorer: SideExplorerState;
  current: string | null;
  onPick: (documentId: string) => void;
  label?: string;
}) {
  const { scopeRef, folder, entries, listState, enter, back } = explorer;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only catches ArrowLeft bubbling from the rows, which are the focusable controls.
    <div
      ref={scopeRef}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" && folder) {
          event.preventDefault();
          back();
        }
      }}
    >
      <PickerSection
        label={!folder ? label : undefined}
        state={
          folder && entries.length === 0 ? (
            <ListLine density="menu" iconSlot status={listState === "loading"}>
              {listState === "loading" ? (
                <Trans>Loading…</Trans>
              ) : listState === "failed" ? (
                <Trans>Couldn't open this folder.</Trans>
              ) : (
                <Trans>This folder is empty.</Trans>
              )}
            </ListLine>
          ) : undefined
        }
      >
        {entries.map(({ node, here, disabled }) => (
          <li key={node.id}>
            <ListRow
              density="menu"
              current={!node.folder && (node.documentId ?? node.id) === current}
              selected={here}
              disabled={disabled}
              onOpen={() => (node.folder ? enter(node) : onPick(node.documentId ?? node.id))}
              leading={<node.icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
              title={node.name}
              suffix={node.suffix}
              trailing={
                node.folder ? (
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                ) : undefined
              }
            />
          </li>
        ))}
      </PickerSection>
    </div>
  );
}
