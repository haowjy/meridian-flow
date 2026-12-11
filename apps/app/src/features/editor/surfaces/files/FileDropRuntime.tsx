import { mountMode, parseToolAddress } from "@meridian/contracts/address";
import { ASSETS_FOLDER, sourceAddress, sourcePathOf } from "@meridian/contracts/protocol";
import type { Editor } from "@tiptap/core";
import { useEffect } from "react";

import { startContextUpload, uploadContextFile } from "@/client/api/context-upload-api";
import { registerFileDropHost } from "@/core/editor/file-drop";

import { useEditorScope } from "../../editor-scope";

export function FileDropRuntime({
  editor,
  documentId,
  holderUri,
}: {
  editor: Editor | null;
  documentId: string;
  holderUri: string | null;
}) {
  const { projectId, workId, rootThreadId } = useEditorScope();
  const parsed = holderUri ? parseToolAddress(holderUri) : null;
  const scheme = parsed && mountMode(parsed.mount) !== "read" && sourcePathOf(parsed)?.scheme;

  useEffect(() => {
    if (!editor || !projectId || !scheme || rootThreadId) return;
    const query: Record<string, string> = workId ? { workId } : {};
    const target = (intakeId: string, file: File) => ({ projectId, scheme, query, intakeId, file });
    return registerFileDropHost(editor, {
      hostDocumentId: documentId,
      inlineImages: true,
      uriFor: (name) => {
        try {
          return sourceAddress(scheme, `${ASSETS_FOLDER}/${name}`).normalized;
        } catch {
          return null;
        }
      },
      reserve: async ({ documentId: intakeId, file }) =>
        (await startContextUpload(target(intakeId, file))).name,
      send: ({ documentId: intakeId, file, signal, onProgress }) =>
        uploadContextFile({ ...target(intakeId, file), signal, onProgress }),
    });
  }, [editor, documentId, projectId, scheme, workId, rootThreadId]);

  return null;
}
