import { z } from "zod";
import { type DraftId, isDraftId } from "./ids.js";

export const ResolveDocumentLinksRequestSchema = z
  .object({
    rootThreadId: z.string().uuid().nullable().optional(),
    draftId: z.custom<DraftId>(isDraftId).nullable().optional(),
    workId: z.string().uuid().nullable().optional(),
    chatId: z.string().uuid().nullable().optional(),
    baseUri: z.string().max(2048).nullable(),
    holderDocumentId: z.string().uuid().optional(),
    links: z
      .array(
        z.object({
          ref: z.string().max(80).nullable(),
          href: z.string().max(2048),
        }),
      )
      .min(1)
      .max(200),
  })
  .refine((request) => !(request.rootThreadId && request.workId), {
    message: "Choose a Work or lineage Scratch owner, not both",
  });

export type ResolveDocumentLinksRequest = z.infer<typeof ResolveDocumentLinksRequestSchema>;

export type DocumentLinkAnswer =
  | {
      state: "document";
      document: {
        id: string;
        title: string;
        scheme: string;
        path: string;
        uri: string;
        unmounted?: { id: string; title: string };
        workId: string | null;
        rootThreadId?: string | null;
        chatThreadId?: string | null;
        file?: { fileType: string; mimeType: string | null; sizeBytes: number | null };
      };
      inDraft: boolean;
      draft?: { draftId: DraftId };
      settled?: true;
    }
  | {
      state: "folder";
      folder: {
        id: string;
        name: string;
        uri: string;
      };
    }
  | { state: "gone"; settled?: true; trashedDocumentId?: string }
  | { state: "uploading" }
  | { state: "abandoned" }
  | { state: "missing"; uri: string }
  | { state: "unresolvable" };

// Link resolution answers stay in request order
export type ResolveDocumentLinksResponse = {
  answers: DocumentLinkAnswer[];
  holderUri?: string;
};
