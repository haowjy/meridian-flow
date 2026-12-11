import { useMemo } from "react";
import { useChatUploads } from "@/client/query/useChatUploads";
import { useProjectThreads } from "@/client/query/useProjectThreads";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import { topChatOf } from "@/client/query/useTopChat";
import { useProjectDocumentNavigationProjectId } from "@/features/project/context/open-project-document";
import type { TranscriptReferenceResolution } from "@/rich-content/TranscriptReference";

const NOTHING: ReadonlyMap<string, TranscriptReferenceResolution> = new Map();

export function useReferenceAvailability(
  keys: readonly string[],
  threadId?: string | null,
): ReadonlyMap<string, TranscriptReferenceResolution> {
  const projectId = useProjectDocumentNavigationProjectId();
  const trees = useProjectTrees(projectId ?? "");
  const key = keys.join("\u0000");
  const { threads } = useProjectThreads(projectId ?? "", {
    enabled: Boolean(projectId && threadId && key),
  });
  const thread = threadId
    ? (threads?.find((candidate) => candidate.id === threadId) ?? null)
    : null;
  const chatId = topChatOf(thread, threads)?.chatId ?? (thread ? null : (threadId ?? null));
  const {
    uploads,
    isLoading: uploadsLoading,
    isError: uploadsError,
  } = useChatUploads(projectId ?? "", key ? chatId : null);
  return useMemo(() => {
    if (!projectId || !trees.isComplete || !key) return NOTHING;
    const uploadsById = new Map(uploads.map((upload) => [upload.documentId, upload]));
    const answers = new Map<string, TranscriptReferenceResolution>();
    for (const each of key.split("\u0000")) {
      if (each.startsWith("folder:")) {
        const folderId = each.slice("folder:".length);
        const found = trees.sources
          .map((source) => trees.tree(source.id)?.entry(folderId))
          .find((entry) => entry?.kind === "dir");
        answers.set(
          each,
          found
            ? { kind: "folder", id: folderId, uri: found.uri, label: found.name, available: true }
            : { kind: "folder", id: folderId, available: false },
        );
        continue;
      }
      const documentId = each.slice("document:".length);
      const place = trees.find(documentId);
      if (place) {
        answers.set(each, {
          kind: "document",
          id: documentId,
          uri: place.file.uri,
          label: place.file.name,
          available: true,
        });
        continue;
      }
      const upload = uploadsById.get(documentId);
      if (upload) {
        answers.set(each, {
          kind: "document",
          id: documentId,
          uri: upload.uri,
          label: upload.name,
          available: true,
        });
        continue;
      }
      // Wait for the chat uploads list before marking a missing document unavailable, since a
      // chat upload is absent from the project file trees.
      if (chatId && (uploadsLoading || uploadsError)) continue;
      answers.set(each, { kind: "document", id: documentId, available: false });
    }
    return answers;
  }, [projectId, trees, key, uploads, chatId, uploadsLoading, uploadsError]);
}
