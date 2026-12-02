import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { entrySegment } from "@meridian/contracts/protocol";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Fragment, useEffect, useRef } from "react";
import { useProject } from "@/client/query/useProjectList";
import { type DrillNode, useDrill } from "@/components/app/DrillInMenu";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { PickerSection } from "@/components/ui/picker";
import { useOnScreenChatScratchSource } from "../chat/use-chat-scratch-source";
import { useProjectMenuSource } from "../context/use-project-menu-source";
import type { BrowseFolderTarget } from "./SideView";

const NO_TRAIL: readonly DrillNode[] = [];

export function SideExplorer({
  projectId,
  current,
  onPick,
  targetFolder,
  onFolderChange,
  label,
  editableOnly = true,
}: {
  projectId: string;
  current: string | null;
  onPick: (documentId: string) => void;
  targetFolder?: BrowseFolderTarget | null;
  onFolderChange?: (inFolder: boolean) => void;
  label?: string;
  editableOnly?: boolean;
}) {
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
  const lastSeq = useRef(0);
  useEffect(() => {
    if (targetFolder && targetFolder.seq !== lastSeq.current) {
      lastSeq.current = targetFolder.seq;
      jump(targetFolder.folderId);
    } else if (!targetFolder && lastSeq.current !== 0) {
      lastSeq.current = 0;
      jump(null);
    }
  }, [targetFolder, jump]);
  const inFolder = folder !== null;
  useEffect(() => {
    onFolderChange?.(inFolder);
  }, [inFolder, onFolderChange]);
  const jumpAndFocus = (folderId: string | null) => {
    jump(folderId);
    requestAnimationFrame(() => {
      scopeRef.current?.querySelector<HTMLElement>("[data-list-item]:not(:disabled)")?.focus();
    });
  };
  const listState = loadState(trail);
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
      {folder ? (
        <div className="mb-1 flex items-center border-b border-border-subtle pb-1.5 pl-1">
          <IconButton
            size="sm"
            variant="ghost"
            label={t`Back from ${folder.title ?? entrySegment(folder.name, folder.suffix)}`}
            onClick={back}
            className="size-6 shrink-0 text-muted-foreground"
          >
            <ChevronLeft aria-hidden className="size-4" />
          </IconButton>
          <nav
            aria-label={t`Folder path`}
            className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-xs text-muted-foreground"
          >
            <button
              type="button"
              onClick={() => jumpAndFocus(null)}
              className="focus-ring shrink-0 rounded px-1 py-0.5 transition-colors hover:bg-ink-fill hover:text-foreground coarse:min-h-11 coarse:px-2"
            >
              <Trans>Files</Trans>
            </button>
            {trail.map((crumb, index) => {
              const isLast = index === trail.length - 1;
              const crumbName = crumb.title ?? entrySegment(crumb.name, crumb.suffix);
              return (
                <Fragment key={crumb.id}>
                  <span aria-hidden className="shrink-0 text-muted-foreground/60">
                    /
                  </span>
                  {isLast ? (
                    <span className="truncate px-1 py-0.5 font-medium text-foreground">
                      {crumbName}
                    </span>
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
        </div>
      ) : null}
      <PickerSection
        label={!folder ? label : undefined}
        state={
          folder && entries.length === 0 && listState !== "ready" ? (
            <ListLine density="menu" iconSlot status={listState === "loading"}>
              {listState === "loading" ? (
                <Trans>Loading…</Trans>
              ) : (
                <Trans>Couldn't open this folder.</Trans>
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
