import { serializeTransport } from "@meridian/contracts/protocol";
import { effortLevels } from "@meridian-flow/mars-schema";
import { defineEventHandler } from "nitro/h3";
import { requireAppUser } from "../../lib/auth-gate.js";
import { modelAliases, registeredModels as registered } from "../../lib/gateway/registry.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const [gatewayModels, providerAccounts] = await Promise.all([
    Promise.resolve(app.gateway.listModels()),
    app.providerCredentials.listProviders(user.userId),
  ]);
  const activeByoProviders = new Set<string>(
    providerAccounts
      .filter((account) => account.route === "api_key" && account.apiKey !== null)
      .map((account) => account.provider),
  );
  const usable = new Set(
    gatewayModels
      .filter(
        (model) =>
          app.flowBackedProviders.has(model.provider) || activeByoProviders.has(model.provider),
      )
      .map((model) => model.id),
  );
  const known = new Map(
    [...gatewayModels, ...registered.values()].map((model) => [model.id, model] as const),
  );
  const models = [...known.values()].map(({ id, displayName, reasoning }) => {
    // A model only the gateway lists (the mock provider) is what this deployment runs: list it first-class.
    const entry = registered.get(id);
    return {
      id,
      name: displayName,
      maker: entry?.maker ?? null,
      available: usable.has(id),
      efforts: reasoning.efforts,
      tier: entry?.tier ?? "primary",
      newest: entry?.newest ?? true,
    };
  });
  return serializeTransport({
    models,
    reasoningLevels: effortLevels(),
    aliases: modelAliases(gatewayModels),
  });
});
