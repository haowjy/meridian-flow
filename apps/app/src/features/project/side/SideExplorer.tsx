import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { entrySegment } from "@meridian/contracts/protocol";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef } from "react";
import { useProject } from "@/client/query/useProjectList";
import { type DrillNode, useDrill } from "@/components/app/DrillInMenu";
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
}: {
  projectId: string;
  current: string | null;
  onPick: (documentId: string) => void;
  targetFolder?: BrowseFolderTarget | null;
  onFolderChange?: (inFolder: boolean) => void;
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
    isDisabled: (node) => !node.folder && node.editable === false,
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
      <PickerSection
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
        {folder ? (
          <li>
            <ListRow
              density="menu"
              onOpen={back}
              leading={
                <ChevronLeft className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              }
              title={folder.title ?? folder.name}
              {...(folder.title ? {} : { suffix: folder.suffix })}
              controlProps={{
                "aria-label": t`Back from ${folder.title ?? entrySegment(folder.name, folder.suffix)}`,
              }}
            />
          </li>
        ) : null}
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
