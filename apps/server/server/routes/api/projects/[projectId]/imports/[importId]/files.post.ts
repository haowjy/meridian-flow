import { defineEventHandler } from "nitro/h3";
import { readImportParts } from "../../../../../../lib/import-body.js";
import { resolveImportRoute } from "../../../../../../lib/import-route.js";
export default defineEventHandler(async (event) => {
  const route = await resolveImportRoute(event, "upload");
  return route.write(() =>
    route.service.receive(route.importId(), route.projectId, (signal) =>
      readImportParts(event, signal),
    ),
  );
});
