import { t } from "@lingui/core/macro";
import { type NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import { type CSSProperties, useSyncExternalStore } from "react";
import type { ComposerPendingUploadAttrs } from "@/client/chat-submissions/composer-document";
import {
  LinkChipMedia,
  LinkChipRemoveButton,
  LinkChipRetryButton,
} from "@/components/app/link-chip/LinkChipMedia";
import { linkChipAttributes } from "@/core/editor/links";
import { type UploadState, uploads } from "@/core/uploads/upload-store";
import {
  attachmentHoverProps,
  attachmentKeyForUpload,
  classifyAttachmentMedia,
} from "./attachment-model";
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

  const media = classifyAttachmentMedia({ name: upload.name, mimeType: upload.mimeType });
  const thumbnailUrl = media.isImage ? getLocalUploadPreview(upload.intakeId) : null;
  const retryable = state.kind === "failed" && state.retryable;
  const chipState = state.kind === "uploading" ? "uploading" : retryable ? "failed" : "refused";
  const uploadAttr = state.kind === "uploading" ? "uploading" : "failed";
  const progressStyle =
    state.kind === "uploading"
      ? ({
          "--link-upload-progress": state.percent !== null ? `${state.percent}%` : "0%",
        } as CSSProperties)
      : undefined;

  const retry = () => uploads.retry(upload.intakeId);

  const remove = () => {
    const pos = getPos();
    if (pos === undefined || editor.isDestroyed || !editor.isEditable) return;
    editor.view.dispatch(editor.state.tr.delete(pos, pos + node.nodeSize));
    editor.commands.focus(undefined, { scrollIntoView: false });
  };

  return (
    <NodeViewWrapper as="span" contentEditable={false}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Failed upload chip retries on click or Enter when retryable and contains inline action buttons. */}
      {/* biome-ignore lint/a11y/useSemanticElements: Inline upload chip sits inside ProseMirror text and cannot be a fieldset. */}
      <span
        data-composer-upload={chipState}
        data-intake-id={upload.intakeId}
        data-name={upload.name}
        data-link-chip-media=""
        data-link-upload={uploadAttr}
        style={progressStyle}
        title={state.kind === "failed" ? `${upload.name}: ${state.message}` : upload.name}
        role="group"
        tabIndex={retryable ? 0 : undefined}
        aria-label={
          state.kind === "uploading"
            ? t`Uploading ${upload.name}`
            : retryable
              ? t`Failed upload: ${upload.name}`
              : `${upload.name}: ${state.message}`
        }
        {...linkChipAttributes({ state: "filled", icon: "uploads" })}
        {...attachmentHoverProps(attachmentKeyForUpload(upload.intakeId))}
        onClick={
          retryable
            ? (event) => {
                event.preventDefault();
                retry();
              }
            : undefined
        }
        onKeyDown={
          retryable
            ? (event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                event.stopPropagation();
                retry();
              }
            : undefined
        }
      >
        <LinkChipMedia
          name={upload.name}
          fileType={media.fileType}
          isImage={media.isImage}
          thumbnailUrl={thumbnailUrl}
          dimmed
        />
        <span className="min-w-0 truncate">{upload.name}</span>
        {retryable ? <LinkChipRetryButton name={upload.name} onRetry={retry} /> : null}
        <LinkChipRemoveButton name={upload.name} onRemove={remove} />
      </span>
    </NodeViewWrapper>
  );
}
