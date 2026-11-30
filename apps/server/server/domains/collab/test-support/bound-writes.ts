import type { DocumentId, ThreadId } from "@meridian/contracts/runtime";
import type { DocumentWriteOrigin, MarkdownDocumentStore } from "../contracts.js";

export async function writeMarkdown(
  documents: Pick<MarkdownDocumentStore, "writeDocument">,
  input: {
    documentId: DocumentId | string;
    markdown: string;
    origin: DocumentWriteOrigin;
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
