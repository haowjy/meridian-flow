import type { DocumentProperties, SpaceProperties } from "@meridian/contracts";
import type { DocumentId, UserId } from "@meridian/contracts/runtime";
import { aliasesFromProperties } from "@meridian/markup/frontmatter";
import { createError } from "nitro/h3";
import type { CollabDomain } from "../domains/collab/index.js";
import type { FileAccess } from "../domains/file-policy/index.js";
import { type ProjectRepository, requireSpaceRole } from "../domains/projects/index.js";
import { LIVE_TREE, type TreeReader } from "../domains/tree/index.js";
import { parseDocumentProperties } from "./document-properties.js";
import { documentTarget, requireFileGrant } from "./file-access-http.js";

export interface DocumentPropertiesRouteDeps {
  fileAccess: Pick<FileAccess, "authorize">;
  projectRepo: Pick<ProjectRepository, "findForMember">;
  liveDocuments: Pick<TreeReader, "findById">;
  documentSync: Pick<CollabDomain, "readMarkdownRoom">;
}

export interface SpacePropertiesRouteDeps {
  fileAccess: Pick<FileAccess, "listAccess">;
  projectRepo: Pick<ProjectRepository, "findForMember">;
  documentSync: Pick<CollabDomain, "readListProperties">;
}

const MAX_SUGGESTED_KEYS = 200;
const MAX_SUGGESTED_VALUES_PER_KEY = 100;
// Offered in every Space, after the names its notes already use.
const BUILT_IN_KEYS = ["tags", "aliases"];

export async function readSpacePropertiesForRoute(
  deps: SpacePropertiesRouteDeps,
  input: { userId: string; projectId: string },
): Promise<SpaceProperties> {
  await requireSpaceRole({ projects: deps.projectRepo }, input.projectId, input.userId, "read");
  const rows = await deps.documentSync.readListProperties({
    kind: "project",
    projectId: input.projectId,
  });
  if (rows.length === 0) return { keys: [...BUILT_IN_KEYS], listValues: [], aliases: [] };

  const access = await deps.fileAccess.listAccess(
    { accountId: input.userId as UserId },
    rows.map((row) => row.id),
  );

  const keyCounts = new Map<string, number>();
  const valueCounts = new Map<string, Map<string, number>>();
  const aliases: SpaceProperties["aliases"] = [];

  for (const row of rows) {
    if (!access.has(row.id)) continue;
    const named = aliasesFromProperties(row.properties);
    if (named.length > 0) aliases.push([row.id, named]);
    for (const [key, value] of Object.entries(row.properties)) {
      if (!key) continue;
      keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
      if (Array.isArray(value)) {
        let counts = valueCounts.get(key);
        for (const item of value) {
          if (typeof item !== "string" || item.length === 0) continue;
          if (!counts) {
            counts = new Map();
            valueCounts.set(key, counts);
          }
          counts.set(item, (counts.get(item) ?? 0) + 1);
        }
      }
    }
  }

  const rankByFrequency = (entries: Iterable<[string, number]>, limit: number): string[] =>
    [...entries]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit)
      .map(([name]) => name);

  const used = rankByFrequency(keyCounts.entries(), MAX_SUGGESTED_KEYS);
  const keys = [...used, ...BUILT_IN_KEYS.filter((key) => !keyCounts.has(key))];
  const listValues: SpaceProperties["listValues"] = [];
  for (const key of keys) {
    const counts = valueCounts.get(key);
    if (counts && counts.size > 0) {
      listValues.push([key, rankByFrequency(counts.entries(), MAX_SUGGESTED_VALUES_PER_KEY)]);
    }
  }

  return { keys, listValues, aliases };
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
