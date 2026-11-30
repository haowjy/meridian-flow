import type { DocumentId } from "@meridian/contracts/runtime";
import type { DocumentSessionRegistryPort } from "./document-session-registry";

declare const registry: DocumentSessionRegistryPort;
declare const documentId: DocumentId;
declare const ownerId: string;

// @ts-expect-error live get requires a lease
registry.get(documentId);
// @ts-expect-error restart requires a lease
registry.restartUnavailableRoom(documentId);
// @ts-expect-error retain requires leases, not ids
registry.retain(ownerId, [documentId]);
type PublicRegistryModule = typeof import("./document-session-registry");
// @ts-expect-error concrete implementation is not exported by the public module
export type ConcreteRegistryMustRemainPrivate = PublicRegistryModule["DocumentSessionRegistry"];
