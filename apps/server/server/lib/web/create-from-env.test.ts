import type { EventRecord } from "@meridian/contracts/observability";
import { expect, it } from "vitest";
import { createWebFromEnv } from "./create-from-env.js";

const events = () => {
  const observed: EventRecord[] = [];
  return {
    observed,
    emit: (event: EventRecord) => {
      observed.push(event);
    },
    emitBatch: (batch: EventRecord[]) => {
      observed.push(...batch);
    },
    flush: async () => {},
  };
};

it("validates both lists at startup, including prototype names", () => {
  expect(() => createWebFromEnv({ FLOW_WEB_SEARCH_PROVIDERS: "exa, nowhere" }, events())).toThrow(
    'Unknown provider "nowhere" in FLOW_WEB_SEARCH_PROVIDERS',
  );
  expect(() => createWebFromEnv({ FLOW_WEB_FETCH_FALLBACKS: "constructor" }, events())).toThrow(
    'Unknown provider "constructor" in FLOW_WEB_FETCH_FALLBACKS',
  );
});

it("reports missing keys and answers with the fake in test without a provider call", async () => {
  const sink = events();
  const client = createWebFromEnv(
    {
      NODE_ENV: "test",
      FLOW_WEB_SEARCH_PROVIDERS: " exa ,  , deepseek, exa ",
      FLOW_WEB_FETCH_FALLBACKS: "",
    },
    sink,
  );
  expect(sink.observed.map(({ payload }) => payload)).toEqual([
    { provider: "exa", fields: ["FLOW_WEB_SEARCH_PROVIDERS", "FLOW_EXA_API_KEY"] },
    {
      provider: "deepseek",
      fields: ["FLOW_WEB_SEARCH_PROVIDERS", "FLOW_DEEPSEEK_API_KEY"],
    },
  ]);
  expect(await client.search({ query: "a test" })).toMatchObject({
    kind: "found",
    results: [],
    provider: "fake-search",
  });
});

it("does not mask absent production keys with fake results", async () => {
  const client = createWebFromEnv({ NODE_ENV: "production" }, events());
  expect(await client.search({ query: "a test" })).toMatchObject({ kind: "unavailable" });
});
