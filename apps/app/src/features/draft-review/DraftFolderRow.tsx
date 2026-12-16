import { t } from "@lingui/core/macro";
import { COMMENT_FOLDER } from "@meridian/contracts/address";
import { readSegment } from "@meridian/contracts/protocol";
import { Folder as FolderIcon, MessageSquare } from "lucide-react";
import type { ReviewFileTarget } from "@/client/query/work-draft-files";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { ListRow } from "@/components/ui/list-row";
import { DisclosureMark } from "@/components/ui/marks";
import { ChangeKindBadge } from "./DraftFileRow";
import { type ChangeGroup, landingFaultSentence } from "./tree-groups";
import { folderChangeBadge, folderChangeTooltip } from "./tree-line";

export function DraftFolderRow({
  folder,
  depth,
  open,
  onToggle,
  files,
}: {
  folder: NonNullable<ChangeGroup<ReviewFileTarget>["folder"]>;
  depth: number;
  open: boolean;
  onToggle: () => void;
  files: readonly ReviewFileTarget[];
}) {
  const { name, change } = folder;
  const isCommentFolder = readSegment(name).name === COMMENT_FOLDER;
  const badgeKind = folderChangeBadge(change);
  const trailing =
    badgeKind || files.length > 0 ? (
      <span className="inline-flex shrink-0 items-center gap-1">
        <ChangeKindBadge kind={badgeKind} />
        {files.length > 0 ? <DisclosureMark open={open} /> : null}
      </span>
    ) : undefined;
  return (
    <li data-change-folder={folder.id}>
      <ListRow
        icon={isCommentFolder ? MessageSquare : FolderIcon}
        depth={depth}
        onOpen={onToggle}
        crossedOut={change.kind === "deleted"}
        tooltip={folderChangeTooltip(change) ?? undefined}
        controlProps={files.length > 0 ? { "aria-expanded": open } : undefined}
        trailing={trailing}
        title={isCommentFolder ? t`Comments` : name}
        below={
          folder.fault ? (
            <div className="pl-1">
              <InlineErrorRow
                message={landingFaultSentence(folder.fault)}
                className="p-0 text-xs"
              />
            </div>
          ) : null
        }
      />
    </li>
  );
}
