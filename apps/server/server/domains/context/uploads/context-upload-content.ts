import { canonicalContextUri } from "@meridian/contracts/context-uri";
import { classifyFiletype, splitExtension } from "@meridian/contracts/protocol";
import { projectBrowseContextUri } from "../browse-layer-scheme.js";
import type { ContextPort } from "../ports/context-port.js";
import type { UnifiedContextPortFactory } from "../unified-context-port-factory.js";
import type {
  PlacedUpload,
  UploadContentPort,
  UploadReservation,
  UploadSourceDestination,
} from "./upload-intake.js";

export function createContextUploadContentPort(
  contextPorts: UnifiedContextPortFactory,
): UploadContentPort {
  function portFor(
    reservation: Pick<UploadReservation, "projectId" | "owner">,
    actorUserId: string,
    source?: UploadSourceDestination,
  ): ContextPort {
    if (source) return source.port;
    if (reservation.owner.kind !== "chat") throw new Error("A chat upload needs its chat");
    return contextPorts.forProject(reservation.projectId, actorUserId, new Map(), undefined, {
      chatId: reservation.owner.chatId,
      chatRef: null,
    });
  }

  const writeUri = (reservation: PlacedUpload, source?: UploadSourceDestination) =>
    source
      ? projectBrowseContextUri(source.scheme, reservation.finalPath, source.authority)
      : canonicalContextUri("uploads", reservation.finalPath, { kind: "contextual" });

  return {
    async persist(input) {
      const { source } = input;
      const uri = writeUri(input.reservation, source);
      const port = portFor(input.reservation, input.actorUserId, source);
      const origin = {
        type: "import" as const,
        userId: input.actorUserId,
        source: "upload",
        filename: input.reservation.filename,
        sourceId: input.reservation.intakeId,
      };
      const classification = classifyFiletype(input.reservation.fileType);
      const result =
        classification.kind === "tracked"
          ? await port.createTrackedDocument(uri, input.text, {
              documentId: input.reservation.documentId,
              origin,
            })
          : await port.writeBinary(uri, {
              documentId: input.reservation.documentId,
              fileType: classification.kind === "unknown" ? "binary" : classification.fileType,
              storageUrl: input.storageUrl ?? "",
              mimeType: input.mimeType,
              sizeBytes: input.sizeBytes,
              hasPreview: input.hasPreview,
              ...(input.keptAsFile || source
                ? { filename: splitExtension(input.reservation.finalPath.split("/").pop() ?? "") }
                : {}),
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
