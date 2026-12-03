import { importAreaPath } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type { Database } from "@meridian/database";
import { and, eq, isNull } from "drizzle-orm";
import {
  currentDrizzleDb,
  runInRootDrizzleReadSnapshot,
} from "../../../shared/drizzle-transaction.js";
import {
  createTreeReader,
  LIVE_TREE,
  listIdOf,
  loadDocumentAddresses,
  visibleDocuments,
  visibleFolders,
} from "../../tree/index.js";
import type { ContextImportRead } from "../ports/context-import-read.js";

export function createDrizzleContextImportRead(db: Database, projectId: string): ContextImportRead {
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
    linkCandidates: () =>
      runInRootDrizzleReadSnapshot(db, async () => {
        const listId = await listIdOf(db, { kind: "project", projectId });
        if (!listId) return [];
        const vd = visibleDocuments(LIVE_TREE);
        const rows = await currentDrizzleDb(db)
          .select({
            id: vd.id,
            filetype: vd.fileType,
            metadata: vd.metadata,
          })
          .from(vd)
          .where(eq(vd.listId, listId));
        const addresses = new Map(
          (
            await loadDocumentAddresses(currentDrizzleDb(db), { ids: rows.map((row) => row.id) })
          ).map((address) => [address.documentId, address]),
        );
        return rows.map((row) => {
          const address = addresses.get(row.id);
          if (!address || address.deleted)
            throw new Error(`Live import candidate disappeared: ${row.id}`);
          return {
            id: row.id,
            uri: address.uri,
            path: address.path,
            aliases: Array.isArray(row.metadata.aliases)
              ? row.metadata.aliases.filter((alias): alias is string => typeof alias === "string")
              : [],
            filetype: row.filetype,
          };
        });
      }),
  };
}
