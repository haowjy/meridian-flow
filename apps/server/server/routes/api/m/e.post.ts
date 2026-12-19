import { assertBodySize, defineEventHandler, readBody, setResponseStatus } from "nitro/h3";
import { requireAppUser } from "../../../lib/auth-gate.js";
import { limitUser } from "../../../lib/rate-limit.js";
import { ingestClientTelemetry } from "../../../lib/telemetry-route.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  limitUser("telemetry", user.userId);
  await assertBodySize(event, 32 * 1024);
  await ingestClientTelemetry(
    { accountSettings: app.accountSettings, rawTelemetrySink: app.rawTelemetrySink },
    user.userId,
    await readBody(event),
  );
  setResponseStatus(event, 204);
  return null;
});
