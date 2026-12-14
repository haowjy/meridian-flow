import { IMPORT_ADMISSION } from "@meridian/contracts";
import { defineEventHandler } from "nitro/h3";
import { z } from "zod";
import { ImportError } from "../../../../../../domains/import/index.js";
import {
  IMPORT_FILES_BODY_MAX_BYTES,
  readImportJsonBody,
} from "../../../../../../lib/import-body.js";
import { resolveImportRoute } from "../../../../../../lib/import-route.js";

const finishEntrySchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("stored"),
      entryId: z.number().int().nonnegative(),
      objectKey: z.string().min(1).max(1024),
      sizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      changedAfterPick: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("oversize"),
      entryId: z.number().int().nonnegative(),
    })
    .strict(),
]);

const finishSchema = z
  .object({
    entries: z.array(finishEntrySchema).max(IMPORT_ADMISSION.partsPerRequest),
  })
  .strict();

export default defineEventHandler(async (event) => {
  const route = await resolveImportRoute(event, "upload");
  return route.write(() =>
    route.service.receive(route.importId(), route.projectId, async (signal) => {
      const body = await readImportJsonBody(event, {
        maxBytes: IMPORT_FILES_BODY_MAX_BYTES,
        tooLargeCode: "request_too_large",
        invalidCode: "invalid_import_file_parts",
        signal,
      });
      const parsed = finishSchema.safeParse(body);
      if (!parsed.success) throw new ImportError(400, "invalid_import_file_parts");
      return parsed.data.entries;
    }),
  );
});
