import { parseToolAddress } from "@meridian/contracts/address";
import type { ContextImportDestinationLookup } from "../../context/index.js";
import { ImportError } from "../domain/manifest.js";
import type { ImportDestination } from "../ports/import-tree-writer.js";
export function createContextImportTreeWriter(
  locations: ContextImportDestinationLookup,
): ImportDestination {
  return {
    async destination(uri) {
      const parsed = parseToolAddress(uri);
      if (parsed?.mount.kind !== "space") throw new ImportError(400, "destination_invalid");
      const { path } = parsed;
      const segments = path.split("/").filter(Boolean);
      if (!segments.length) return { folderId: null };
      const found = await locations.findFolder(segments);
      if (!found) throw new ImportError(404, "destination_not_found");
      return found;
    },
  };
}
