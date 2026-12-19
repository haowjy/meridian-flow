import type { DocumentId, DraftId, ProjectId } from "@meridian/contracts";
import { isReservedCommentPath } from "@meridian/contracts/address";
import type { ContextReadResponse } from "@meridian/contracts/protocol";
import { createError } from "nitro/h3";
import { fileRefOfVisible, type ProjectContextAvailabilityPort } from "../domains/context/index.js";
import { fileRefOfChatUpload } from "../domains/context/uploads/index.js";
import { isPdfHeadReadable, PDF_HEAD_CHECK_BYTES } from "../domains/file-intake/index.js";
import type { FileAccess } from "../domains/file-policy/index.js";
import { type EventSink, emitEvent } from "../domains/observability/index.js";
import { type ProjectRepository, requireSpaceRole } from "../domains/projects/index.js";
import {
  drawObjectKey,
  type ObjectStorePort,
  objectStoreKeyFromStorageUrl,
} from "../domains/storage/index.js";
import { LIVE_TREE, type TreeReader, type TreeView } from "../domains/tree/tree-view.js";
import type { AppServices } from "./app.js";
import { documentTarget, requireFileGrant } from "./file-access-http.js";

export interface ContextReadRouteDeps {
  fileAccess: Pick<FileAccess, "authorize">;
  projectRepo: ProjectRepository;
  availability: ProjectContextAvailabilityPort;
  liveDocuments: Pick<TreeReader, "findById">;
  chatUploads: Pick<AppServices["chatUploads"], "byDocumentId">;
  documentSync: Pick<AppServices["documentSync"], "readAsMarkdown">;
  links: Pick<AppServices["linkScopes"], "within">;
  objectStore: ObjectStorePort;
  eventSink: EventSink;
}

export async function handleContextReadRequest(
  deps: ContextReadRouteDeps,
  input: { projectId: string; userId: string; documentId: string; draftId?: DraftId },
): Promise<ContextReadResponse> {
  await requireSpaceRole({ projects: deps.projectRepo }, input.projectId, input.userId, "read");
  const view: TreeView = input.draftId ? { kind: "draft", draftId: input.draftId } : LIVE_TREE;
  const { documents } = await deps.availability.placed(
    {
      projectId: input.projectId as ProjectId,
      documentIds: [input.documentId],
      view,
    },
    { userId: input.userId },
  );
  const placed = documents.get(input.documentId);
  if (!placed || isReservedCommentPath(placed.entry.path.join("/")))
    throw createError({ statusCode: 404, message: "Document not found" });
  const documentId = placed.entry.entryId;
  await requireFileGrant(
    deps.fileAccess,
    input.userId,
    input.draftId
      ? { kind: "draft", documentId: documentId as DocumentId, draftId: input.draftId }
      : documentTarget(documentId),
    "read",
  );
  const ref = await (async () => {
    if (placed.authority.kind === "chat") {
      const row = await deps.chatUploads.byDocumentId(documentId);
      return row ? fileRefOfChatUpload(row) : null;
    }
    const found = await deps.liveDocuments.findById(view, documentId as DocumentId);
    return found.kind === "found" ? fileRefOfVisible(found.document) : null;
  })();
  if (!ref) throw createError({ statusCode: 404, message: "Document not found" });
  if (!ref.ok) throw createError({ statusCode: 502, message: "Document storage is inconsistent" });
  if (ref.value.kind === "tracked") {
    const read = await deps.links.within(
      { projectId: input.projectId, viewer: { accountId: input.userId } },
      () => deps.documentSync.readAsMarkdown(documentId),
    );
    if (!read.ok)
      throw createError({
        statusCode: 503,
        message: "The document couldn't be read right now.",
        data: { retryable: true },
      });
    return {
      kind: "tracked",
      content: read.value,
      schemaType: ref.value.schemaType,
      filetype: ref.value.filetype,
    };
  }
  const key = objectStoreKeyFromStorageUrl(ref.value.storageUrl);
  if (!key) throw createError({ statusCode: 502, message: "Context storage URL is invalid" });
  const signed = await deps.objectStore.getSignedUrl(key);
  if (!signed.ok) {
    emitEvent(deps.eventSink, {
      level: "warn",
      source: "lib.context-read",
      name: "signed_url.failed",
      payload: {
        projectId: input.projectId,
        uri: placed.entry.uri,
        storageKey: key,
        error: signed.error,
      },
    });
    if (signed.error.code === "not_found")
      throw createError({ statusCode: 404, message: "Context path not found" });
    throw createError({ statusCode: 502, message: "Failed to resolve context file URL" });
  }
  const mimeType = ref.value.mimeType;
  let drawUrl: string | null = null;
  if (ref.value.fileType === "pdf") {
    const head = await deps.objectStore.readHead(key, PDF_HEAD_CHECK_BYTES);
    if (head.ok && isPdfHeadReadable(head.value.head, head.value.sizeBytes)) {
      drawUrl = signed.value;
    }
  } else {
    const drawKey = drawObjectKey({ key, mimeType, hasPreview: ref.value.hasPreview ?? false });
    drawUrl =
      drawKey === key
        ? signed.value
        : drawKey
          ? await deps.objectStore.getSignedUrl(drawKey).then((r) => (r.ok ? r.value : null))
          : null;
  }
  return {
    kind: "binary",
    url: signed.value,
    ...(drawUrl ? { drawUrl } : {}),
    fileType: ref.value.fileType,
    mimeType,
    sizeBytes: ref.value.sizeBytes ?? null,
  };
}
