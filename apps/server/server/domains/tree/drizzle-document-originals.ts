import type { DocumentId, ProjectId } from "@meridian/contracts";
import type { Database } from "@meridian/database";
import { documentOriginals, documents, treeNodes } from "@meridian/database/schema";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

// An original is a tree file: its bytes are on its tree row, and its `documents` copy is stale.

export type DocumentOriginal = {
  documentId: DocumentId;
  originalDocumentId: DocumentId;
  storageUrl: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
};

export type DocumentOriginalSummary = {
  documentId: DocumentId;
  originalDocumentId: DocumentId;
  filename: string;
  mimeType: string;
  sizeBytes: number;
};

export interface DocumentOriginalsRepository {
  findByDocumentId(documentId: DocumentId): Promise<DocumentOriginal | null>;
  listByProjectId(projectId: ProjectId): Promise<DocumentOriginalSummary[]>;
}

export function createDrizzleDocumentOriginals(db: Database): DocumentOriginalsRepository {
  const originalDoc = alias(documents, "original_documents");

  return {
    async findByDocumentId(documentId) {
      const [row] = await db
        .select({
          documentId: documentOriginals.documentId,
          originalDocumentId: documentOriginals.originalDocumentId,
          storageUrl: treeNodes.storageUrl,
          filename: treeNodes.name,
          mimeType: treeNodes.mimeType,
          sizeBytes: treeNodes.sizeBytes,
        })
        .from(documentOriginals)
        .innerJoin(documents, eq(documents.id, documentOriginals.documentId))
        .innerJoin(originalDoc, eq(originalDoc.id, documentOriginals.originalDocumentId))
        .innerJoin(treeNodes, eq(treeNodes.id, documentOriginals.originalDocumentId))
        .where(
          and(
            eq(documentOriginals.documentId, documentId),
            isNull(documents.contentPurgedAt),
            isNull(originalDoc.contentPurgedAt),
            isNotNull(treeNodes.storageUrl),
            isNull(treeNodes.trashRecord),
          ),
        )
        .limit(1);
      if (!row?.storageUrl || !row.mimeType) return null;
      return {
        documentId: row.documentId,
        originalDocumentId: row.originalDocumentId,
        storageUrl: row.storageUrl,
        filename: row.filename,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes ?? 0,
      };
    },

    async listByProjectId(projectId) {
      const rows = await db
        .select({
          documentId: documentOriginals.documentId,
          originalDocumentId: documentOriginals.originalDocumentId,
          filename: treeNodes.name,
          mimeType: treeNodes.mimeType,
          sizeBytes: treeNodes.sizeBytes,
        })
        .from(documentOriginals)
        .innerJoin(documents, eq(documents.id, documentOriginals.documentId))
        .innerJoin(originalDoc, eq(originalDoc.id, documentOriginals.originalDocumentId))
        .innerJoin(treeNodes, eq(treeNodes.id, documentOriginals.originalDocumentId))
        .where(
          and(
            eq(documents.projectId, projectId),
            isNull(documents.contentPurgedAt),
            isNull(originalDoc.contentPurgedAt),
            isNotNull(treeNodes.storageUrl),
            isNull(treeNodes.trashRecord),
          ),
        );
      return rows.flatMap((row) =>
        row.mimeType
          ? [
              {
                documentId: row.documentId,
                originalDocumentId: row.originalDocumentId,
                filename: row.filename,
                mimeType: row.mimeType,
                sizeBytes: row.sizeBytes ?? 0,
              },
            ]
          : [],
      );
    },
  };
}
