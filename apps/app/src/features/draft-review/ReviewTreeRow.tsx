import { Trans } from "@lingui/react/macro";
import { addressTitle } from "@meridian/contracts";
import { FolderInput, Trash2 } from "lucide-react";
import { useOwnerDrafts } from "@/client/query/useOwnerDrafts";
import { DocumentNotice } from "@/components/app/DocumentNotice";
import { folderOf } from "@/features/chat/document-display-name";
import { useReviewMode } from "./review-mode";

export function ReviewTreeRow({ documentId }: { documentId: string }) {
  const mode = useReviewMode();
  const rows = useOwnerDrafts(mode?.projectId ?? null, mode?.draftId ?? null).files ?? [];
  if (!mode || mode.documentId !== documentId) return null;
  const row = rows.find((file) => file.documentId === documentId)?.item;
  const tree = row?.tree;
  if (!row || !(tree?.deleted || tree?.movedFrom)) return null;
  const from = tree?.movedFrom?.path;
  const moved = from ? `${folderOf(from)}${addressTitle(from) ?? ""}` : undefined;
  return (
    <div className="px-4 pt-3" data-review-tree-row>
      <DocumentNotice
        icon={
          tree?.deleted ? (
            <Trash2 aria-hidden className="size-4" />
          ) : (
            <FolderInput aria-hidden className="size-4" />
          )
        }
      >
        {tree?.deleted ? <Trans>Deleted in this draft</Trans> : <Trans>Was {moved}</Trans>}
      </DocumentNotice>
    </div>
  );
}
