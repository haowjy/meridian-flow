import { parseContextUri } from "@meridian/contracts/context-uri";
import type { Editor } from "@tiptap/core";
import { useLayoutEffect, useMemo } from "react";

import { getContextUploadStatus, uploadContextFile } from "@/client/api/context-upload-api";
import { apiFetch } from "@/client/api/http-client";
import {
  type ImageBytesPort,
  type ImageUploadPort,
  registerImageIngressHost,
  registerImageUploadStatusCheck,
} from "@/core/editor/images";
import type { UploadStatusCheck } from "@/core/uploads/upload-store";

export function ImageIngressRuntime({
  editor,
  projectId,
  holderUri,
}: {
  editor: Editor | null;
  projectId: string | undefined;
  holderUri: string | null;
}) {
  const parsed = holderUri ? parseContextUri(holderUri) : null;
  const scheme = parsed?.ok ? (parsed.value.scheme === "user" ? "user" : "manuscript") : null;
  const upload = useMemo<ImageUploadPort | null>(
    () => (projectId && scheme ? pictureUploadPort(projectId, scheme) : null),
    [projectId, scheme],
  );
  const checkStatus = useMemo<UploadStatusCheck | null>(
    () =>
      projectId
        ? ({ id, signal }) => getContextUploadStatus({ projectId, intakeId: id, signal })
        : null,
    [projectId],
  );

  useLayoutEffect(() => {
    if (!editor || !upload) return;
    return registerImageIngressHost(editor, { upload, fetchBytes: fetchImageBytes });
  }, [editor, upload]);

  useLayoutEffect(() => {
    if (!editor || !checkStatus) return;
    return registerImageUploadStatusCheck(editor, checkStatus);
  }, [editor, checkStatus]);

  return null;
}

function pictureUploadPort(projectId: string, scheme: "user" | "manuscript"): ImageUploadPort {
  return async ({ id, file, alt, signal, onProgress }) => {
    const stored = await uploadContextFile({
      projectId,
      scheme,
      query: {},
      intakeId: id,
      file,
      signal,
      onProgress,
    });
    return { src: `asset:${stored.documentId}`, alt: alt || null };
  };
}

const fetchImageBytes: ImageBytesPort = async ({ url, filename, signal }) => {
  try {
    const response = await apiFetch(url, { signal });
    if (!response.ok) return null;
    const blob = await response.blob();
    if (!blob.type.startsWith("image/")) return null;
    return new File([blob], filename, { type: blob.type });
  } catch {
    return null;
  }
};
