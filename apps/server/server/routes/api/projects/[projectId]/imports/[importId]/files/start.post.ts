import { IMPORT_ADMISSION } from "@meridian/contracts";
import { defineEventHandler } from "nitro/h3";
import { z } from "zod";
import { ImportError } from "../../../../../../../domains/import/index.js";
import {
  IMPORT_FILES_BODY_MAX_BYTES,
  readImportJsonBody,
} from "../../../../../../../lib/import-body.js";
import { resolveImportRoute } from "../../../../../../../lib/import-route.js";

const startSchema = z
  .object({
    entries: z
      .array(
        // Not strict: tabs opened before a deploy still send a `mimeType` the server ignores.
        z.object({
          entryId: z.number().int().nonnegative(),
          sizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        }),
      )
      .max(IMPORT_ADMISSION.partsPerRequest),
  })
  .strict();

export default defineEventHandler(async (event) => {
  const route = await resolveImportRoute(event, "upload");
  return route.write(async () => {
    const body = await readImportJsonBody(event, {
      maxBytes: IMPORT_FILES_BODY_MAX_BYTES,
      tooLargeCode: "request_too_large",
      invalidCode: "invalid_import_file_parts",
    });
    const parsed = startSchema.safeParse(body);
    if (!parsed.success) throw new ImportError(400, "invalid_import_file_parts");
    return route.service.startFiles(route.importId(), route.projectId, parsed.data);
  });
});
