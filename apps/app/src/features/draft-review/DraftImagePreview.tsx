import { t } from "@lingui/core/macro";
import { FileCard } from "@/components/app/FileCard";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAssetImageRenderState } from "@/core/editor/asset-image-render-state";

export type DraftImagePreviewTarget = {
  projectId: string;
  draftId: string;
  documentId: string;
  name: string;
};

export function DraftImagePreview({
  target,
  onClose,
}: {
  target: DraftImagePreviewTarget | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="viewer">{target ? <PreviewBody target={target} /> : null}</DialogContent>
    </Dialog>
  );
}

function PreviewBody({ target }: { target: DraftImagePreviewTarget }) {
  const [state, actions] = useAssetImageRenderState({
    projectId: target.projectId,
    owner: target.draftId,
    src: `asset:${target.documentId}`,
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle className="truncate">{target.name}</DialogTitle>
        <DialogDescription>{t`Waiting for your review`}</DialogDescription>
      </DialogHeader>
      <div className="grid min-h-32 place-items-center">
        {state.kind === "file" ? (
          <FileCard
            name={state.file.name}
            mimeType={state.file.mimeType}
            sizeBytes={state.file.sizeBytes}
            url={state.file.downloadUrl}
          />
        ) : state.url ? (
          <img
            src={state.url}
            alt={target.name}
            onError={actions.imageLoadFailed}
            onLoad={actions.imageDisplayed}
            className="max-h-[60svh] max-w-full rounded-md border border-border object-contain"
          />
        ) : (
          <p className="text-xs text-muted-foreground">
            {"message" in state && state.message ? state.message : t`Loading`}
          </p>
        )}
      </div>
    </>
  );
}
