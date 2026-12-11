import { t } from "@lingui/core/macro";
import { type NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import { type CSSProperties, useSyncExternalStore } from "react";
import type { ComposerPendingUploadAttrs } from "@/client/chat-submissions/composer-document";
import { linkChipAttributes } from "@/core/editor/links";
import { type UploadState, uploads } from "@/core/uploads/upload-store";
import {
  attachmentHoverProps,
  attachmentKeyForUpload,
  classifyAttachmentMedia,
} from "./attachment-model";

function readUploadState(intakeId: string): UploadState {
  return (
    uploads.read(intakeId) ?? {
      kind: "failed",
      message: t`The upload was stopped.`,
      retryable: false,
    }
  );
}

export function ComposerUploadChipView({ node }: NodeViewProps) {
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
  const retryable = state.kind === "failed" && state.retryable;
  const chipState = state.kind === "uploading" ? "uploading" : retryable ? "failed" : "refused";
  const uploadAttr = state.kind === "uploading" ? "uploading" : "failed";
  const detail =
    state.kind === "uploading"
      ? state.percent === null
        ? t`Uploading`
        : t`Uploading ${state.percent}%`
      : retryable
        ? t`Upload failed. Click to retry`
        : state.message;
  const progressStyle =
    state.kind === "uploading"
      ? ({
          "--link-upload-progress": state.percent !== null ? `${state.percent}%` : "0%",
        } as CSSProperties)
      : undefined;

  const retry = () => uploads.retry(upload.intakeId);

  return (
    <NodeViewWrapper as="span" contentEditable={false}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Retryable failed upload chip retries on click or Enter. */}
      {/* biome-ignore lint/a11y/useSemanticElements: Inline upload chip sits inside ProseMirror text and cannot be a fieldset. */}
      <span
        data-composer-upload={chipState}
        data-intake-id={upload.intakeId}
        data-name={upload.name}
        data-link-upload={uploadAttr}
        data-link-detail={detail}
        style={progressStyle}
        title={state.kind === "failed" ? `${upload.name}: ${state.message}` : upload.name}
        role="group"
        tabIndex={retryable ? 0 : undefined}
        aria-label={
          state.kind === "uploading"
            ? t`Uploading ${upload.name}`
            : retryable
              ? t`Failed upload: ${upload.name}. Click to retry`
              : `${upload.name}: ${state.message}`
        }
        {...linkChipAttributes({
          state: "dashed",
          icon: media.isImage ? "image" : "uploads",
        })}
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
        {upload.name}
      </span>
    </NodeViewWrapper>
  );
}
