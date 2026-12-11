import { t } from "@lingui/core/macro";
import { type NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import { useSyncExternalStore } from "react";
import type { ComposerPendingUploadAttrs } from "@/client/chat-submissions/composer-document";
import { type UploadState, uploads } from "@/core/uploads/upload-store";
import { attachmentKeyForUpload, inferUploadFileType, isImageAttachment } from "./attachment-model";
import { InlineUploadChip } from "./InlineUploadChip";
import { getLocalUploadPreview } from "./upload-preview-cache";

function readUploadState(intakeId: string): UploadState {
  return (
    uploads.read(intakeId) ?? {
      kind: "failed",
      message: t`The upload was stopped.`,
      retryable: false,
    }
  );
}

export function ComposerUploadChipView({ editor, node, getPos }: NodeViewProps) {
  const upload = node.attrs.upload as ComposerPendingUploadAttrs;
  const state = useSyncExternalStore(
    (listener) =>
      uploads.subscribe((changed) => {
        if (changed.has(upload.intakeId)) listener();
      }),
    () => readUploadState(upload.intakeId),
    () => ({ kind: "uploading" as const, percent: null }),
  );

  const fileType = inferUploadFileType(null, upload.name, upload.mimeType);
  const isImage = isImageAttachment(fileType, upload.name, upload.mimeType);
  const thumbnailUrl = isImage ? getLocalUploadPreview(upload.intakeId) : null;
  const retryable = state.kind === "failed" && state.retryable;
  const chipState = state.kind === "uploading" ? "uploading" : retryable ? "failed" : "refused";

  const remove = () => {
    const pos = getPos();
    if (pos === undefined || editor.isDestroyed || !editor.isEditable) return;
    editor.view.dispatch(editor.state.tr.delete(pos, pos + node.nodeSize));
    editor.commands.focus(undefined, { scrollIntoView: false });
  };

  return (
    <NodeViewWrapper as="span" contentEditable={false}>
      <InlineUploadChip
        hoverKey={attachmentKeyForUpload(upload.intakeId)}
        name={upload.name}
        fileType={fileType}
        isImage={isImage}
        thumbnailUrl={thumbnailUrl}
        state={chipState}
        errorMessage={state.kind === "failed" ? state.message : undefined}
        onRetry={retryable ? () => uploads.retry(upload.intakeId) : undefined}
        onRemove={remove}
        chipProps={
          {
            "data-composer-upload": chipState,
            "data-intake-id": upload.intakeId,
            "data-name": upload.name,
            role: "status",
            "aria-label":
              state.kind === "uploading"
                ? t`Uploading ${upload.name}`
                : retryable
                  ? t`Failed upload: ${upload.name}`
                  : `${upload.name}: ${state.message}`,
          } as Record<string, string | undefined>
        }
      />
    </NodeViewWrapper>
  );
}
