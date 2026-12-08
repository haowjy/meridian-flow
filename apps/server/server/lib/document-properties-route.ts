import type { DocumentProperties } from "@meridian/contracts";
import type { DocumentId } from "@meridian/contracts/runtime";
import { createError } from "nitro/h3";
import type { CollabDomain } from "../domains/collab/index.js";
import { parseDocumentProperties } from "../domains/context/index.js";
import type { FileAccess } from "../domains/file-policy/index.js";
import { type ProjectRepository, requireSpaceRole } from "../domains/projects/index.js";
import { LIVE_TREE, type TreeReader } from "../domains/tree/index.js";
import { documentTarget, requireFileGrant } from "./file-access-http.js";

export interface DocumentPropertiesRouteDeps {
  fileAccess: Pick<FileAccess, "authorize">;
  projectRepo: Pick<ProjectRepository, "findForMember">;
  liveDocuments: Pick<TreeReader, "findById">;
  documentSync: Pick<CollabDomain, "readMarkdownRoom">;
}

export async function readDocumentPropertiesForRoute(
  deps: DocumentPropertiesRouteDeps,
  input: { userId: string; projectId: string; documentId: string },
): Promise<DocumentProperties> {
  await requireSpaceRole({ projects: deps.projectRepo }, input.projectId, input.userId, "read");
  await requireFileGrant(deps.fileAccess, input.userId, documentTarget(input.documentId), "read");
  const found = await deps.liveDocuments.findById(LIVE_TREE, input.documentId);
  if (
    found.kind !== "found" ||
    found.document.fileType !== "markdown" ||
    found.document.storageUrl !== null
  ) {
    throw createError({ statusCode: 404, message: "Document has no properties" });
  }
  const text = await deps.documentSync.readMarkdownRoom(
    { kind: "live", documentId: input.documentId as DocumentId },
    async (doc) => {
      const first = doc.project()[0]?.node;
      return first?.type.name === "frontmatter" ? first.textContent : null;
    },
  );
  if (text === null) throw createError({ statusCode: 404, message: "Document has no properties" });
  return parseDocumentProperties(text);
}
