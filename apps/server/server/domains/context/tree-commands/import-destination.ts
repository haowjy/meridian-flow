import type { Database } from "@meridian/database";
import { createTreeReader, LIVE_TREE, listIdOf } from "../../tree/index.js";
import type { ContextImportDestinationLookup } from "../ports/context-import-destination.js";

export function createDrizzleContextImportDestinationLookup(
  db: Database,
  projectId: string,
): ContextImportDestinationLookup {
  const tree = createTreeReader(db);
  return {
    async findFolder(segments) {
      const listId = await listIdOf(db, { kind: "project", projectId });
      if (!listId) return null;
      const found = await tree.resolvePath(LIVE_TREE, { listId, path: segments.join("/") });
      return found.kind === "found" && found.node.kind === "folder"
        ? { folderId: found.node.folder.id }
        : null;
    },
  };
}
