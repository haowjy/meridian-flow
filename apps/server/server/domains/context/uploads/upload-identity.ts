import { type Filetype, readSegment, splitExtension } from "@meridian/contracts/protocol";
import type { ImageDimensions } from "@meridian/contracts/threads";
import type { Database } from "@meridian/database";
import { documents as documentsTable } from "@meridian/database/schema";
import { inArray } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { isUuid } from "../../../shared/uuid.js";
import {
  chatUploadUri,
  LIVE_TREE,
  loadChatUploadRows,
  visibleDocumentFields,
  visibleDocuments,
} from "../../tree/index.js";

export interface UploadIdentity {
  intakeId: string | null;
  documentId: string;
  name: string;
  extension: string;
  fileType: Filetype;
  mimeType: string | null;
  sizeBytes: number | null;
  storageUrl: string | null;
  hasPreview: boolean;
  imageDimensions: ImageDimensions | null;
  previewDimensions: ImageDimensions | null;
  updatedAt: string;
  uri: string;
  ownerChatId: string | null;
}

export interface UploadIdentityPort {
  lookupUpload(documentId: string): Promise<UploadIdentity | null>;
  lookupDocument(documentId: string): Promise<UploadIdentity | null>;
  lookupDocuments(documentIds: readonly string[]): Promise<UploadIdentity[]>;
  existingDocumentIds(documentIds: readonly string[]): Promise<ReadonlySet<string>>;
}

function dimensionsOf(width: number | null, height: number | null): ImageDimensions | null {
  return width !== null && height !== null ? { width, height } : null;
}

export function createDrizzleUploadIdentityPort(db: Database): UploadIdentityPort {
  async function uploads(ids: readonly string[]): Promise<UploadIdentity[]> {
    return (await loadChatUploadRows(db, { ids }))
      .filter((row) => !row.hidden && !row.contentPurgedAt && !row.projectDeletedAt)
      .map((row) => ({
        intakeId: row.intakeId,
        documentId: row.documentId,
        name: readSegment(row.path).name,
        extension: splitExtension(readSegment(row.path).name).extension,
        fileType: row.filetype,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        storageUrl: row.storageUrl,
        hasPreview: row.hasPreview,
        imageDimensions: dimensionsOf(row.imageWidth, row.imageHeight),
        previewDimensions: dimensionsOf(row.previewWidth, row.previewHeight),
        updatedAt: row.updatedAt.toISOString(),
        uri: chatUploadUri(row.chatRef, row.path),
        ownerChatId: row.chatId,
      }));
  }

  async function documents(ids: readonly string[]): Promise<UploadIdentity[]> {
    const valid = ids.filter(isUuid);
    if (valid.length === 0) return [];
    const placed = visibleDocuments(LIVE_TREE);
    const rows = await currentDrizzleDb(db)
      .select(visibleDocumentFields(placed))
      .from(placed)
      .where(inArray(placed.id, valid));
    const found = new Set(rows.map(({ id }) => id));
    return [
      ...rows.map(
        (document): UploadIdentity => ({
          intakeId: null,
          documentId: document.id,
          name: document.name,
          extension: document.extension,
          fileType: document.fileType as Filetype,
          mimeType: document.mimeType,
          sizeBytes: document.sizeBytes,
          storageUrl: document.storageUrl,
          hasPreview: document.hasPreview,
          imageDimensions: dimensionsOf(document.imageWidth, document.imageHeight),
          previewDimensions: dimensionsOf(document.previewWidth, document.previewHeight),
          updatedAt: document.updatedAt.toISOString(),
          uri: "",
          ownerChatId: null,
        }),
      ),
      ...(await uploads(valid.filter((id) => !found.has(id)))),
    ];
  }
  return {
    async lookupUpload(documentId) {
      return (await uploads([documentId]))[0] ?? null;
    },
    async lookupDocument(documentId) {
      return (await documents([documentId]))[0] ?? null;
    },
    lookupDocuments: documents,
    async existingDocumentIds(ids) {
      const valid = ids.filter(isUuid);
      if (valid.length === 0) return new Set();
      const rows = await currentDrizzleDb(db)
        .select({ id: documentsTable.id })
        .from(documentsTable)
        .where(inArray(documentsTable.id, valid));
      return new Set(rows.map(({ id }) => id));
    },
  };
}
