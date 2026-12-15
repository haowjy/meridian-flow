import { serializeTransport } from "@meridian/contracts/protocol";
import type { AiProviderId } from "@meridian/contracts/providers";
import { effortLevels } from "@meridian-flow/mars-schema";
import { defineEventHandler } from "nitro/h3";
import { requireAppUser } from "../../lib/auth-gate.js";
import { modelAliases, registeredModels as registered } from "../../lib/gateway/registry.js";
import { byoProviderFor } from "../../shared/model-availability.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const gatewayModels = app.gateway.listModels();
  const gatewayById = new Map(gatewayModels.map((model) => [model.id, model] as const));
  const accounts = await app.providerCredentials.listProviders(user.userId);
  const activeByoProviders = new Set<AiProviderId>(
    accounts
      .filter((account) => account.route === "api_key" && account.apiKey !== null)
      .map((account) => account.provider),
  );
  const pausedByoProviders = new Set<AiProviderId>(
    accounts
      .filter((account) => account.route === "flow" && account.apiKey !== null)
      .map((account) => account.provider),
  );
  const usable = new Set(
    gatewayModels
      .filter((model) => app.modelAvailability.isUsable(model, activeByoProviders))
      .map((model) => model.id),
  );
  const known = new Map(
    [...gatewayModels, ...registered.values()].map((model) => [model.id, model] as const),
  );
  const models = [...known.values()].map(({ id, displayName, reasoning }) => {
    // A model only the gateway lists (the mock provider) is what this deployment runs: list it first-class.
    const entry = registered.get(id);
    const modelRef = {
      id,
      provider: gatewayById.get(id)?.provider,
      maker: entry?.maker,
    };
    return {
      id,
      name: displayName,
      maker: entry?.maker ?? null,
      available: usable.has(id),
      byoProvider: byoProviderFor(modelRef, activeByoProviders),
      pausedByoProvider: byoProviderFor(modelRef, pausedByoProviders),
      efforts: reasoning.efforts,
      tier: entry?.tier ?? "primary",
      newest: entry?.newest ?? true,
    };
  });
  return serializeTransport({
    models,
    reasoningLevels: effortLevels(),
    defaultModelId: app.gateway.getDefaultModel() ?? null,
    aliases: modelAliases(gatewayModels),
  });
});
