import type { ProviderAttempt } from "@meridian-flow/runtime/web";
import {
  createExaContentsProvider,
  createParallelExtractProvider,
  createTinyFetchProvider,
  createWebReader,
} from "@meridian-flow/runtime/web/read";
import {
  createDeepSeekSearchProvider,
  createExaSearchProvider,
  createParallelSearchProvider,
  createSearchChain,
  createTinySearchProvider,
} from "@meridian-flow/runtime/web/search";
import { createFakeSearchProvider } from "@meridian-flow/runtime/web/testing";
import { type EventSink, emitEvent } from "../../domains/observability/index.js";
import type { WebPort } from "../../domains/runtime/ports/web.js";
import { publicAddressDispatcher } from "../public-address-dispatcher.js";

type ProviderFactory<T> = readonly [key: string, create: (options: { apiKey: string }) => T];

const SEARCH = {
  tinysearch: ["FLOW_TINYFISH_API_KEY", createTinySearchProvider],
  deepseek: ["FLOW_DEEPSEEK_API_KEY", createDeepSeekSearchProvider],
  parallel: ["FLOW_PARALLEL_API_KEY", createParallelSearchProvider],
  exa: ["FLOW_EXA_API_KEY", createExaSearchProvider],
} as const;

const SEARCH_ESTIMATES_MICRO_USD = new Map([
  ["tinysearch", 0],
  ["deepseek", 750],
  ["parallel", 1000],
  ["exa", 4000],
  ["fake-search", 0],
]);

const FALLBACKS = {
  tinyfetch: ["FLOW_TINYFISH_API_KEY", createTinyFetchProvider],
  exa: ["FLOW_EXA_API_KEY", createExaContentsProvider],
  parallel: ["FLOW_PARALLEL_API_KEY", createParallelExtractProvider],
} as const;

export function createWebFromEnv(env: NodeJS.ProcessEnv, events: EventSink): WebPort {
  function providers<T>(
    variable: string,
    defaults: string,
    factories: Record<string, ProviderFactory<T>>,
  ): T[] {
    const names = new Set(
      (env[variable] ?? defaults)
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean),
    );
    return [...names].flatMap((provider) => {
      if (!Object.hasOwn(factories, provider))
        throw new Error(`Unknown provider "${provider}" in ${variable}`);
      const [key, create] = factories[provider];
      const apiKey = env[key]?.trim();
      if (apiKey) return [create({ apiKey })];
      emitEvent(events, {
        source: "web.config",
        name: "web.provider_skipped",
        level: "info",
        payload: { provider, fields: [variable, key] },
      });
      return [];
    });
  }

  const onAttempt = (operation: "search" | "fetch") => (attempt: ProviderAttempt) => {
    const { provider, durationMs, outcome, errorKind } = attempt;
    emitEvent(events, {
      source: "web.providers",
      name: `web.${operation}.${outcome}`,
      level: errorKind === "auth_failed" ? "error" : "info",
      payload: { provider, durationMs, ...(errorKind ? { failureCode: errorKind } : {}) },
    });
  };
  const search = providers("FLOW_WEB_SEARCH_PROVIDERS", "tinysearch,deepseek,parallel,exa", SEARCH);
  if (
    search.length === 0 &&
    ["dev", undefined].includes(env.APP_ENV) &&
    ["development", "test", undefined].includes(env.NODE_ENV)
  ) {
    search.push(createFakeSearchProvider());
  }
  const searchChain = createSearchChain(search, { onAttempt: onAttempt("search") });
  return {
    async search(input, signal) {
      const outcome = await searchChain.search(input, signal);
      if (outcome.kind === "found") {
        const { provider, results } = outcome;
        emitEvent(events, {
          source: "web.billing",
          name: "web.search_served",
          level: "info",
          payload: {
            provider,
            resultCount: results.length,
            estimateMicroUsd: SEARCH_ESTIMATES_MICRO_USD.get(provider) ?? null,
          },
        });
      }
      return outcome;
    },
    ...createWebReader({
      fallbacks: providers("FLOW_WEB_FETCH_FALLBACKS", "tinyfetch,exa", FALLBACKS),
      userAgent: "MeridianFlow/1.0 (+https://github.com/haowjy/meridian-flow)",
      honorRobotsTxt: true,
      dispatcher: publicAddressDispatcher,
      onAttempt: onAttempt("fetch"),
    }),
  };
}
