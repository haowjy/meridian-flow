import type { ChatUploadsResult } from "@meridian/contracts/protocol";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { getChatUploadFacts } from "@/client/api/projects-api";
import { useIsThreadPendingCreation } from "@/client/stores";
import type { DocumentReference } from "@/core/completion";
import { HINT_BACKED_QUERY } from "./AppQueryProvider";
import { projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";

export type ChatUpload = ChatUploadsResult["uploads"][number] & {
  reference: DocumentReference | null;
  fileKind: "document" | "asset";
};

const NO_UPLOADS: ChatUpload[] = [];

export function useChatUploads(projectId: string, chatId: string | null | undefined) {
  const isPendingCreation = useIsThreadPendingCreation(chatId ?? null);
  const facts = useQuery({
    queryKey: projectQueryKeys.chatUploads(projectId, chatId ?? ""),
    queryFn: ({ signal }) => getChatUploadFacts(projectId, chatId ?? "", signal),
    enabled: projectReadEnabled(Boolean(chatId) && !isPendingCreation),
    ...HINT_BACKED_QUERY,
  });
  const uploads = useMemo<ChatUpload[]>(
    () =>
      facts.data?.uploads.map((row) => ({
        ...row,
        fileKind: row.editable ? "document" : "asset",
        reference: chatId
          ? {
              kind: "document",
              documentId: row.documentId,
              uri: row.uri,
              fileType: row.fileType,
              label: row.name,
              authority: { kind: "chat", projectId, chatId, chatRef: row.chatRef },
            }
          : null,
      })) ?? NO_UPLOADS,
    [chatId, facts.data, projectId],
  );
  return { uploads, isLoading: facts.isLoading, isError: facts.isError };
}
