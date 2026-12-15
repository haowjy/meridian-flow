import type { DocumentId, ProjectId } from "@meridian/contracts";
import type { Database } from "@meridian/database";
import { documentOriginals, documents } from "@meridian/database/schema";
import { and, eq, isNull } from "drizzle-orm";

export type DocumentOriginal = {
  documentId: DocumentId;
  storageUrl: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
};

export type DocumentOriginalSummary = {
  documentId: DocumentId;
  filename: string;
  mimeType: string;
  sizeBytes: number;
};

export interface DocumentOriginalsRepository {
  findByDocumentId(documentId: DocumentId): Promise<DocumentOriginal | null>;
  listByProjectId(projectId: ProjectId): Promise<DocumentOriginalSummary[]>;
}

export function createDrizzleDocumentOriginals(db: Database): DocumentOriginalsRepository {
  return {
    async findByDocumentId(documentId) {
      const [row] = await db
        .select({
          documentId: documentOriginals.documentId,
          storageUrl: documentOriginals.storageUrl,
          filename: documentOriginals.filename,
          mimeType: documentOriginals.mimeType,
          sizeBytes: documentOriginals.sizeBytes,
        })
        .from(documentOriginals)
        .innerJoin(documents, eq(documents.id, documentOriginals.documentId))
        .where(and(eq(documentOriginals.documentId, documentId), isNull(documents.contentPurgedAt)))
        .limit(1);
      return row ?? null;
    },

    async listByProjectId(projectId) {
      return db
        .select({
          documentId: documentOriginals.documentId,
          filename: documentOriginals.filename,
          mimeType: documentOriginals.mimeType,
          sizeBytes: documentOriginals.sizeBytes,
        })
        .from(documentOriginals)
        .innerJoin(documents, eq(documents.id, documentOriginals.documentId))
        .where(and(eq(documents.projectId, projectId), isNull(documents.contentPurgedAt)));
    },
  };
}
