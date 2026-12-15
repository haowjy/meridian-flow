import { t } from "@lingui/core/macro";
import { isReservedCommentPath } from "@meridian/contracts/address";
import type { LandingFault } from "@meridian/project-tree";
import { MessageSquare } from "lucide-react";
import { useState } from "react";
import type { ReviewFileTarget } from "@/client/query/work-draft-files";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { commentFileLabel } from "@/components/comments/comment-file-label";
import { ListRow } from "@/components/ui/list-row";
import { fileKindIcon } from "@/features/project/context/context-file-icon";
import { useReferenceDrag } from "@/features/project/context/entry-drag/reference-source";
import { useItemLauncher } from "@/features/project/review-launch";
import { cn } from "@/lib/utils";
import { draftCopyView } from "./copy-view";
import { DraftImagePreview } from "./DraftImagePreview";
import { ReviewActions } from "./ReviewActions";
import { landingFaultSentence } from "./tree-groups";
import { fileChangeLine, opensAsDocument } from "./tree-line";
import type { WorkDraftCommands } from "./usePressCommands";

export function DraftFileRow({
  projectId,
  draftId,
  file,
  depth,
  fault,
  active,
  canApply,
  canDiscard,
  controller,
  touch,
  fromSidebar,
  onPicked,
}: {
  projectId: string;
  draftId: string;
  file: ReviewFileTarget;
  depth: number;
  fault: LandingFault | null;
  active: boolean;
  canApply: boolean;
  canDiscard: boolean;
  controller: WorkDraftCommands;
  touch: boolean;
  fromSidebar?: boolean;
  onPicked?: () => void;
}) {
  const { openReviewFile } = useItemLauncher(
    fromSidebar ? { to: "main", clearPageVersion: true } : undefined,
  );
  const [previewing, setPreviewing] = useState(false);
  const discard = () => {
    void controller.pressDocument("discard", {
      documentId: file.documentId,
      itemKey: file.item.itemKey,
      listId: file.item.listId,
    });
  };
  const comment = isReservedCommentPath(file.openLocation?.path ?? "");
  const name = comment
    ? commentFileLabel(file.documentName)
    : file.documentName || file.openLocation?.path || t`Untitled document`;
  const copyView = draftCopyView(file, draftId);
  const drag = useReferenceDrag(
    !comment && copyView
      ? {
          ref: { kind: "file", id: file.documentId },
          name,
          kind: file.item.binary ? "asset" : "document",
          view: copyView,
        }
      : null,
  );
  const reviewable = opensAsDocument(file.item);
  const imageOpenable = file.item.binary;
  const opens = !comment && Boolean(file.openLocation) && (reviewable || imageOpenable);
  const review = () => {
    if (comment) return;
    if (reviewable) {
      openReviewFile(file, draftId);
      onPicked?.();
    } else if (imageOpenable) setPreviewing(true);
  };
  const deleted = file.item.tree?.deleted === true;
  return (
    <li data-change-row={file.documentId}>
      <ListRow
        onOpen={review}
        depth={depth}
        current={active}
        disabled={!opens}
        controlProps={drag}
        icon={
          comment
            ? MessageSquare
            : fileKindIcon(file.item.contextLocation?.path ?? file.openLocation?.path ?? name)
        }
        title={<span className={cn("truncate", deleted && "line-through")}>{name}</span>}
        detail={fileChangeLine(file.item)}
        actions={
          canDiscard || canApply ? (
            <ReviewActions
              scope="document"
              labels={{ apply: t`Apply draft of ${name}`, discard: t`Discard draft of ${name}` }}
              density="icon"
              row
              touch={touch}
              disabled={controller.dispositionLocked}
              className={touch ? "gap-0" : "gap-0.5"}
              onDiscard={canDiscard ? discard : undefined}
              onApply={
                canApply
                  ? () => {
                      void controller.pressDocument("apply", {
                        documentId: file.documentId,
                        itemKey: file.item.itemKey,
                        listId: file.item.listId,
                      });
                    }
                  : undefined
              }
            />
          ) : undefined
        }
        below={
          fault ? (
            <div className="pl-1">
              <InlineErrorRow message={landingFaultSentence(fault)} className="p-0 text-xs" />
            </div>
          ) : null
        }
      />
      <DraftImagePreview
        target={previewing ? { projectId, draftId, documentId: file.documentId, name } : null}
        onClose={() => setPreviewing(false)}
      />
    </li>
  );
}
