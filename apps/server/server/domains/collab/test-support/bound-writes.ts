import type { DocumentId, ThreadId } from "@meridian/contracts/runtime";
import type { DocumentOverwriteOrigin, MarkdownDocumentStore } from "../contracts.js";

export async function writeMarkdown(
  documents: Pick<MarkdownDocumentStore, "writeDocument">,
  input: {
    documentId: DocumentId | string;
    markdown: string;
    origin: DocumentOverwriteOrigin;
    threadId?: ThreadId | string;
  },
) {
  return documents.writeDocument({
    documentId: input.documentId as DocumentId,
    markdown: input.markdown,
    origin: input.origin,
    ...(input.threadId ? { threadId: input.threadId as ThreadId } : {}),
  });
}
