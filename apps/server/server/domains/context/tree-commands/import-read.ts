import { importAreaPath } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { JsonValue } from "@meridian/contracts/threads";
import type { Database } from "@meridian/database";
import { aliasesFromProperties, frontmatterProperties } from "@meridian/markup/frontmatter";
import { and, eq, isNull } from "drizzle-orm";
import { chunks } from "../../../shared/chunks.js";
import {
  currentDrizzleDb,
  runInRootDrizzleReadSnapshot,
} from "../../../shared/drizzle-transaction.js";
import type { CollabDomain } from "../../collab/index.js";
import {
  createTreeReader,
  LIVE_TREE,
  listIdOf,
  loadDocumentAddresses,
  visibleDocuments,
  visibleFolders,
} from "../../tree/index.js";
import type { ContextImportRead } from "../ports/context-import-read.js";

export type ImportReadDocuments = Pick<CollabDomain, "readStoredProperties" | "readMarkdownRoom">;

export function createDrizzleContextImportRead(
  db: Database,
  projectId: string,
  documents: ImportReadDocuments,
): ContextImportRead {
  const tree = createTreeReader(db);
  return {
    async destinations(input) {
      const parsed = parseToolAddress(input.destinationUri);
      if (parsed?.mount.kind !== "space") throw new Error("Import destination is invalid");
      const listId = await listIdOf(db, { kind: "project", projectId });
      if (!listId) throw new Error("Import Space tree is missing");
      const selected = input.folderId ? await tree.findFolderById(LIVE_TREE, input.folderId) : null;
      return Promise.all(
        [...new Set(input.areas)].map(async (area) => {
          const path = importAreaPath(area);
          const resolved = path ? await tree.resolvePath(LIVE_TREE, { listId, path }) : null;
          const folder =
            area === "space"
              ? selected?.listId === listId
                ? selected
                : null
              : resolved?.kind === "found" && resolved.node.kind === "folder"
                ? resolved.node.folder
                : null;
          const folderId = folder?.id ?? null;
          const uri = folder?.path || path || ".";
          const fellBack = area === "space" && input.folderId !== null && !folder;
          if (path && !folder) return { area, folderId, uri, fellBack, children: [] };
          const vf = visibleFolders(LIVE_TREE);
          const vd = visibleDocuments(LIVE_TREE);
          const parent = <T>(column: T) =>
            folderId ? eq(column as never, folderId) : isNull(column as never);
          const [folders, files] = await Promise.all([
            currentDrizzleDb(db)
              .select({ id: vf.id, name: vf.name })
              .from(vf)
              .where(and(eq(vf.listId, listId), parent(vf.parentId))),
            currentDrizzleDb(db)
              .select({ id: vd.id, name: vd.name })
              .from(vd)
              .where(and(eq(vd.listId, listId), parent(vd.folderId))),
          ]);
          return {
            area,
            folderId,
            uri,
            fellBack,
            children: [
              ...folders.map(({ id, name }) => ({ id, kind: "folder" as const, name })),
              ...files.map(({ id, name }) => ({ id, kind: "file" as const, name })),
            ],
          };
        }),
      );
    },
    async linkCandidates() {
      const snapshot = await runInRootDrizzleReadSnapshot(db, async () => {
        const listId = await listIdOf(db, { kind: "project", projectId });
        if (!listId) return null;
        const vd = visibleDocuments(LIVE_TREE);
        const rows = await currentDrizzleDb(db)
          .select({
            id: vd.id,
            filetype: vd.fileType,
            storageUrl: vd.storageUrl,
          })
          .from(vd)
          .where(eq(vd.listId, listId));
        const markdownIds = rows
          .filter((row) => row.filetype === "markdown" && row.storageUrl === null)
          .map((row) => row.id as DocumentId);
        const [addressList, storedProperties] = await Promise.all([
          loadDocumentAddresses(currentDrizzleDb(db), { ids: rows.map((row) => row.id) }),
          documents.readStoredProperties(markdownIds),
        ]);
        const addresses = new Map(addressList.map((address) => [address.documentId, address]));
        return { rows, markdownIds, addresses, storedProperties };
      });
      if (!snapshot) return [];
      const properties = new Map<DocumentId, Record<string, JsonValue> | null>(
        snapshot.storedProperties,
      );
      const staleIds = snapshot.markdownIds.filter((id) => !properties.has(id));
      for (const batch of chunks(staleIds, 8)) {
        const entries = await Promise.all(
          batch.map(async (id) => {
            const props = await documents.readMarkdownRoom(
              { kind: "live", documentId: id },
              (doc) => Promise.resolve(frontmatterProperties(doc.project()[0]?.node)),
            );
            return [id, props] as const;
          }),
        );
        for (const [id, props] of entries) properties.set(id, props);
      }
      return snapshot.rows.map((row) => {
        const address = snapshot.addresses.get(row.id);
        if (!address || address.deleted)
          throw new Error(`Live import candidate disappeared: ${row.id}`);
        return {
          id: row.id,
          uri: address.uri,
          path: address.path,
          aliases: aliasesFromProperties(properties.get(row.id as DocumentId)),
          filetype: row.filetype,
        };
      });
    },
  };
}
