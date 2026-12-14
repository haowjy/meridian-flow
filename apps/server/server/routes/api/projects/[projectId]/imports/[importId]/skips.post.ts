import { defineEventHandler } from "nitro/h3";
import { z } from "zod";
import { ImportError } from "../../../../../../domains/import/index.js";
import {
  IMPORT_ENTRIES_BODY_MAX_BYTES,
  readImportJsonBody,
} from "../../../../../../lib/import-body.js";
import { resolveImportRoute } from "../../../../../../lib/import-route.js";
export default defineEventHandler(async (event) => {
  const route = await resolveImportRoute(event);
  return route.write(async () => {
    const body = await readImportJsonBody(event, {
      maxBytes: IMPORT_ENTRIES_BODY_MAX_BYTES,
      tooLargeCode: "request_too_large",
      invalidCode: "invalid_request",
    });
    const parsed = z
      .object({
        entries: z
          .array(
            z
              .object({
                entryId: z.number().int().nonnegative(),
                reason: z.enum(["unreadable", "not_found"]),
              })
              .strict(),
          )
          .max(10_000),
      })
      .strict()
      .safeParse(body);
    if (!parsed.success) throw new ImportError(400, "invalid_request");
    return route.service.skips(route.importId(), route.projectId, parsed.data);
  });
});
