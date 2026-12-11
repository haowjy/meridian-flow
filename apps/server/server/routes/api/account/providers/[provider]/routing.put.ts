import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler, getRouterParam, readBody } from "nitro/h3";
import { requireAppUser } from "../../../../../lib/auth-gate.js";
import {
  parseProviderParam,
  parsePutRouting,
  providerOperation,
} from "../../../../../lib/provider-credentials-route.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const provider = parseProviderParam(getRouterParam(event, "provider"));
  const { route } = parsePutRouting(await readBody(event));
  const updated = await providerOperation(() =>
    app.providerCredentials.setRouting(user.userId, provider, route),
  );
  return serializeTransport({ provider: updated });
});
