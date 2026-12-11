import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler, getRouterParam } from "nitro/h3";
import { requireAppUser } from "../../../../../../lib/auth-gate.js";
import {
  parseProviderParam,
  providerOperation,
} from "../../../../../../lib/provider-credentials-route.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const provider = parseProviderParam(getRouterParam(event, "provider"));
  const updated = await providerOperation(() =>
    app.providerCredentials.checkApiKey(user.userId, provider),
  );
  return serializeTransport({ provider: updated });
});
