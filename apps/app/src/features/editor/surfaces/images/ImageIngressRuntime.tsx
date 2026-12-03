import type { Editor } from "@tiptap/core";
import { useLayoutEffect, useMemo } from "react";

import { getContextUploadStatus, uploadContextFile } from "@/client/api/context-upload-api";
import { apiFetch } from "@/client/api/http-client";
import { useSpaceMounts } from "@/client/query/useSpaceMounts";
import {
  type ImageBytesPort,
  type ImageUploadPort,
  registerImageIngressHost,
  registerImageUploadStatusCheck,
} from "@/core/editor/images";
import type { UploadStatusCheck } from "@/core/uploads/upload-store";
import { useEditorScope } from "../../editor-scope";

export function ImageIngressRuntime({
  editor,
  projectId,
  holderUri,
}: {
  editor: Editor | null;
  projectId: string | undefined;
  holderUri: string | null;
}) {
  const { mountAlias } = useEditorScope();
  const { resolveMount } = useSpaceMounts(projectId ?? "", {
    enabled: Boolean(projectId && mountAlias),
  });
  const uploadSpaceId = mountAlias
    ? (resolveMount(mountAlias)?.targetSpaceId ?? null)
    : (projectId ?? null);
  const upload = useMemo<ImageUploadPort | null>(
    () => (uploadSpaceId && holderUri ? pictureUploadPort(uploadSpaceId) : null),
    [uploadSpaceId, holderUri],
  );
  const checkStatus = useMemo<UploadStatusCheck | null>(
    () =>
      uploadSpaceId
        ? ({ id, signal }) =>
            getContextUploadStatus({ projectId: uploadSpaceId, intakeId: id, signal })
        : null,
    [uploadSpaceId],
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

function pictureUploadPort(projectId: string): ImageUploadPort {
  return async ({ id, file, alt, signal, onProgress }) => {
    const stored = await uploadContextFile({
      projectId,
      scheme: "space",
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
