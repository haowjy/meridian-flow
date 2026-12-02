import { IMPORT_SCHEMES } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import { sourcePathOf } from "@meridian/contracts/protocol";
import type { ContextImportDestinationLookup } from "../../context/index.js";
import { ImportError } from "../domain/manifest.js";
import type { ImportDestination } from "../ports/import-tree-writer.js";
export function createContextImportTreeWriter(
  locations: ContextImportDestinationLookup,
): ImportDestination {
  return {
    async destination(uri) {
      const parsed = parseToolAddress(uri);
      const source = parsed && sourcePathOf(parsed);
      if (!source || !(IMPORT_SCHEMES as readonly string[]).includes(source.scheme))
        throw new ImportError(400, "destination_invalid");
      const { scheme, path } = source;
      const segments = path.split("/").filter(Boolean);
      if (!segments.length) return { folderId: null };
      const found = await locations.findFolder(scheme as (typeof IMPORT_SCHEMES)[number], segments);
      if (!found) throw new ImportError(404, "destination_not_found");
      return found;
    },
  };
}
