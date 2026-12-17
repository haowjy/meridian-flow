import type { DocumentId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import type { CollabDomain } from "../collab/index.js";
import type { Comments } from "../comments/index.js";
import {
  type ContextImportReveal,
  createDrizzleContextImportDestinationLookup,
  createDrizzleContextImportRead,
} from "../context/index.js";
import { type EventSink, emitEvent, unknownToEventPayload } from "../observability/index.js";
import type { WorkProjectionMutation } from "../projects/index.js";
import type { ObjectStorePort } from "../storage/index.js";
import { createContextImportTreeWriter } from "./adapters/context-tree-writer.js";
import { createDrizzleDocxImportFinishing } from "./adapters/drizzle-docx-finishing.js";
import { createDrizzleImportRepository } from "./adapters/drizzle-import-repository.js";
import { createDrizzleOrganizeQueue } from "./adapters/drizzle-organize-queue.js";
import { sweepAgentUploads } from "./domain/agent-upload-staging.js";
import { IMPORT_MAINTENANCE } from "./domain/maintenance-policy.js";
import { sweepImportObjects } from "./domain/object-sweep.js";
import {
  createImportOrganizer,
  type DocxImportFinishingPort,
} from "./domain/organize/organizer.js";
import { createImportAdmission } from "./domain/receive-admission.js";
import { createImportUploadService, queryOpenImports } from "./domain/upload-service.js";
import type { OrganizeWake } from "./ports/organize-wake.js";

export { createAgentUploadStaging } from "./domain/agent-upload-staging.js";
export { IMPORT_LIMITS, ImportError } from "./domain/manifest.js";
export type { ImportPart } from "./domain/receipt.js";

const processAdmission = createImportAdmission();
export type ImportService = ReturnType<typeof createImportUploadService>;
export type ImportOrganizer = ReturnType<typeof createImportOrganizer>;

export function createProductionImportOrganizer(deps: {
  db: Database;
  objects: ObjectStorePort;
  eventSink: EventSink;
  documents: CollabDomain;
  reveal: ContextImportReveal;
  attachImportedComments?(commentIds: readonly DocumentId[]): Promise<void>;
  docxFinishing?: DocxImportFinishingPort;
  comments?: Pick<Comments, "importDocxComments" | "anchorCommentsInDraft">;
  pendingDraft?: Pick<WorkProjectionMutation, "mutate" | "liveChangedUnder">;
}): ImportOrganizer {
  const docxFinishing =
    deps.docxFinishing ??
    (deps.comments && deps.pendingDraft
      ? createDrizzleDocxImportFinishing({
          db: deps.db,
          documents: deps.documents,
          pendingDraft: deps.pendingDraft,
          comments: deps.comments,
        })
      : undefined);
  return createImportOrganizer({
    repository: createDrizzleImportRepository(deps.db),
    queue: createDrizzleOrganizeQueue(deps.db),
    objects: deps.objects,
    binder: deps.documents.importBinder,
    documents: deps.documents,
    read: (record) => {
      if (!record.projectId) throw new Error("Import project is unavailable");
      return createDrizzleContextImportRead(deps.db, record.projectId, deps.documents);
    },
    reveal: deps.reveal,
    ...(deps.attachImportedComments ? { attachImportedComments: deps.attachImportedComments } : {}),
    ...(docxFinishing ? { docxFinishing } : {}),
    previewFailed: (reason) =>
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "import.organize",
        name: "image_preview.failed",
        payload: { reason },
      }),
    diagnostic: (cause, detail) =>
      emitEvent(deps.eventSink, {
        level: "error",
        source: "import.organize",
        name: "pass.failed",
        payload: {
          ...detail,
          ...unknownToEventPayload(cause),
        },
      }),
  });
}
export function createProductionImportService(
  deps: { db: Database; objects: ObjectStorePort; eventSink: EventSink; wake?: OrganizeWake },
  projectId: string,
): ImportService {
  return createImportUploadService({
    repository: createDrizzleImportRepository(deps.db),
    objects: deps.objects,
    admission: processAdmission,
    tree: createContextImportTreeWriter(
      createDrizzleContextImportDestinationLookup(deps.db, projectId),
    ),
    wake: deps.wake ?? { wake() {} },
    reportError: (cause) =>
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "import.upload",
        name: "activity_failed",
        payload: unknownToEventPayload(cause),
      }),
    previewFailed: (reason) =>
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "import.upload",
        name: "image_preview.failed",
        payload: { reason },
      }),
  });
}
export async function listOpenImports(db: Database, userId: string) {
  const repository = createDrizzleImportRepository(db);
  return queryOpenImports(repository, userId);
}
export function createImportObjectSweeper(
  db: Database,
  objects: ObjectStorePort,
  documents: CollabDomain,
) {
  const repository = createDrizzleImportRepository(db);
  let nextAgentSweep = 0;
  async function expiredAgentUploads() {
    if (Date.now() < nextAgentSweep) return 0;
    const swept = await sweepAgentUploads(objects);
    nextAgentSweep = Date.now() + IMPORT_MAINTENANCE.resweepDelayMs;
    return swept;
  }
  return async () => {
    const [result, sweptUploads] = await Promise.all([
      sweepImportObjects(repository, objects, {
        texts: {
          discardUnborn: (documentIds) => documents.endDocumentRooms(documentIds as DocumentId[]),
        },
      }),
      expiredAgentUploads(),
    ]);
    if (result.failed.length)
      throw new AggregateError(
        result.failed.map((f) => f.cause),
        "Import sweep failed",
      );
    return result.swept + sweptUploads;
  };
}
