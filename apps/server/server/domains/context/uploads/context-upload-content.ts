import { classifyFiletype, splitExtension } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { documents } from "@meridian/database/schema";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { MarkdownDocumentStore } from "../../collab/index.js";
import { LIVE_TREE } from "../../tree/index.js";
import { projectBrowseContextUri } from "../browse-layer-scheme.js";
import { seedOriginOf } from "../context/collab-document-sync.js";
import type { UploadContentPort } from "./upload-intake.js";

export function createContextUploadContentPort(
  db: Database,
  documentSync: Pick<MarkdownDocumentStore, "bindMarkdown" | "seedFromMarkdown">,
): UploadContentPort {
  return {
    async persist(input) {
      const { source } = input;

      const origin = {
        type: "import" as const,
        userId: input.actorUserId,
        source: "upload",
        filename: input.reservation.filename,
        sourceId: input.reservation.intakeId,
      };
      const classification = classifyFiletype(input.reservation.fileType);
      const { blob } = input;
      if (!source) {
        const { documentId, projectId, finalPath } = input.reservation;
        await currentDrizzleDb(db)
          .insert(documents)
          .values({
            id: documentId,
            projectId,
            storageUrl: blob?.storageKey ?? null,
            mimeType: blob?.mime ?? input.mimeType,
            sizeBytes: blob?.size ?? input.sizeBytes,
            hasPreview: blob?.hasPreview ?? false,
            imageWidth: blob?.imageDimensions?.width ?? null,
            imageHeight: blob?.imageDimensions?.height ?? null,
            previewWidth: blob?.hasPreview ? (blob.previewDimensions?.width ?? null) : null,
            previewHeight: blob?.hasPreview ? (blob.previewDimensions?.height ?? null) : null,
          });
        if (classification.kind === "tracked" && input.text.length > 0) {
          const content = await documentSync.bindMarkdown({
            holder: { documentId },
            markdown: input.text,
            view: LIVE_TREE,
          });
          const seeded = await documentSync.seedFromMarkdown(
            documentId,
            content,
            seedOriginOf(origin),
          );
          if (!seeded.ok) return { ok: false };
        }
        return { ok: true, finalPath };
      }
      const uri = projectBrowseContextUri(
        source.scheme,
        input.reservation.finalPath,
        source.authority,
      );
      const { port } = source;
      const result =
        classification.kind === "tracked"
          ? await port.createTrackedDocument(uri, input.text, {
              documentId: input.reservation.documentId,
              origin,
            })
          : await port.writeBinary(uri, {
              documentId: input.reservation.documentId,
              fileType: classification.kind === "unknown" ? "binary" : classification.fileType,
              storageUrl: blob?.storageKey ?? "",
              mimeType: blob?.mime ?? input.mimeType,
              sizeBytes: blob?.size ?? input.sizeBytes,
              hasPreview: blob?.hasPreview ?? false,
              imageDimensions: blob?.imageDimensions ?? null,
              previewDimensions: blob?.hasPreview ? (blob.previewDimensions ?? null) : null,
              filename: splitExtension(input.reservation.finalPath.split("/").pop() ?? ""),
              origin,
            });
      if (!result.ok || result.value.documentId !== input.reservation.documentId)
        return { ok: false };
      const { finalPath } = input.reservation;
      const leaf = result.value.uri.slice(result.value.uri.lastIndexOf("/") + 1);
      return { ok: true, finalPath: finalPath.slice(0, finalPath.lastIndexOf("/") + 1) + leaf };
    },
  };
}
