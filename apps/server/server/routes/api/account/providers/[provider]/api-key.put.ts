import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler, getRouterParam, readBody } from "nitro/h3";
import { requireAppUser } from "../../../../../lib/auth-gate.js";
import {
  parseProviderParam,
  parsePutApiKey,
  providerOperation,
} from "../../../../../lib/provider-credentials-route.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const provider = parseProviderParam(getRouterParam(event, "provider"));
  const { apiKey } = parsePutApiKey(await readBody(event));
  const updated = await providerOperation(() =>
    app.providerCredentials.saveApiKey(user.userId, provider, apiKey),
  );
  return serializeTransport({ provider: updated });
});
