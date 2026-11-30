import type { UserId } from "@meridian/contracts";
import type { DocumentOverwriteOrigin, DocumentSeedOrigin, SyncError } from "../../collab/index.js";
import type { AdapterFault } from "../ports/context-adapter.js";
import type { ContextOverwriteOptions, WriteProvenance } from "../ports/context-port.js";

export function syncFault(error: SyncError): AdapterFault {
  return {
    code: "io_error",
    message: error.code === "not_found" ? `Document not found: ${error.documentId}` : error.message,
  };
}

export function seedOriginOf(provenance?: WriteProvenance): DocumentSeedOrigin {
  if (provenance?.type === "import") return provenance;
  return { type: "system" };
}

export function writeOriginOf(
  provenance?: ContextOverwriteOptions["origin"],
): DocumentOverwriteOrigin {
  if (provenance?.type === "human")
    return { type: "user", actorUserId: provenance.userId as UserId };
  return seedOriginOf(provenance);
}
