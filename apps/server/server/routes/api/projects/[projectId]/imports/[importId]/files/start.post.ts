import { IMPORT_ADMISSION } from "@meridian/contracts";
import { defineEventHandler } from "nitro/h3";
import { z } from "zod";
import { ImportError } from "../../../../../../../domains/import/index.js";
import { readImportManifest } from "../../../../../../../lib/import-body.js";
import { resolveImportRoute } from "../../../../../../../lib/import-route.js";

const startSchema = z
  .object({
    entries: z
      .array(
        z
          .object({
            entryId: z.number().int().nonnegative(),
            sizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
            mimeType: z.string().max(255),
          })
          .strict(),
      )
      .max(IMPORT_ADMISSION.partsPerRequest),
  })
  .strict();

export default defineEventHandler(async (event) => {
  const route = await resolveImportRoute(event, "upload");
  return route.write(async () => {
    const parsed = startSchema.safeParse(await readImportManifest(event));
    if (!parsed.success) throw new ImportError(400, "invalid_import_file_parts");
    return route.service.startFiles(route.importId(), route.projectId, parsed.data);
  });
});
