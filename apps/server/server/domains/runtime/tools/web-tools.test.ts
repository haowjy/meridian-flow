import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { Thread } from "@meridian/contracts/threads";
import type { SearchOutcome } from "@meridian-flow/runtime/web";
import { expect, it } from "vitest";
import {
  addressesInReply,
  addressesInText,
  canonicalWebAddress,
} from "../../../shared/web-address.js";
import { createBillingUsagePolicy, createInMemoryCreditLedger } from "../../billing/index.js";
import { createToolExecutor } from "./tool-executor.js";
import { createToolRegistry } from "./tool-registry.js";
import { createWebToolRegistrations } from "./web-tools.js";

it("lowers scheme and host, drops fragments, and keeps exact path and query spelling", () => {
  expect(canonicalWebAddress("HTTPS://EXAMPLE.NET/A_(B)?Q=%3a&a=1#different")).toBe(
    "https://example.net/A_(B)?Q=%3a&a=1",
  );
  expect(canonicalWebAddress("https://user@example.net/a")).toBeNull();
  expect(canonicalWebAddress("file:///tmp/a")).toBeNull();
  expect(addressesInText("[Link](https://example.net/A_(B)?Q=%3a&a=1#writer)")).toEqual([
    "https://example.net/A_(B)?Q=%3a&a=1",
  ]);
  expect(
    addressesInReply({ content: [{ text: 'Reply: "HTTPS://EXAMPLE.NET/A_(B)?Q=%3a&a=1#reply"' }] }),
  ).toEqual(["https://example.net/A_(B)?Q=%3a&a=1"]);
});

it("charges found searches once, including empty results, but does not charge unavailable searches", async () => {
  const ledger = createInMemoryCreditLedger();
  const thread = { id: "chat", rootThreadId: "root", userId: "writer" } as Thread;
  const given = new Set<string>();
  const dialed: string[] = [];
  const executor = createToolRegistry();
  for (const registration of createWebToolRegistrations({
    web: {
      async search({ query }): Promise<SearchOutcome> {
        if (query === "offline")
          return { kind: "unavailable", message: "private diagnostics", attempts: [] };
        const results =
          query === "empty"
            ? []
            : [
                {
                  title: "Page",
                  url: "https://Example.net/A?Q=%3a#provider",
                  snippet: "A result",
                },
              ];
        return { kind: "found", results, provider: "scripted", attempts: [] };
      },
      async read(finalUrl) {
        dialed.push(finalUrl);
        return { kind: "not_found", finalUrl, attempts: [] };
      },
    },
    given: {
      async add(_threadId, urls) {
        for (const url of urls) {
          const canonical = canonicalWebAddress(url);
          if (canonical) given.add(canonical);
        }
      },
      async find(_threadId, address) {
        return given.has(address) ? address : null;
      },
    },
    content: {
      async get() {
        throw new Error("No selector");
      },
      async put() {
        throw new Error("No page");
      },
      page() {
        throw new Error("No page");
      },
      async file() {
        throw new Error("No file");
      },
    },
    threads: { findById: async () => thread },
    billing: createBillingUsagePolicy(ledger),
    searched: () => {},
  }))
    executor.register(registration);
  const tools = createToolExecutor(executor);
  const ctx = {
    threadId: thread.id as ThreadId,
    turnId: "turn" as TurnId,
    agentSlug: null,
    responseIdentity: { modelResponseId: "response" },
  };
  const search = (id: string, query: string) =>
    tools.executeTool({ id, name: "web_search", arguments: { query } }, ctx);
  const total = () => ledger.getThreadDebitTotal({ userId: thread.userId, threadId: thread.id });
  expect((await search("one", "first")).result).toMatchObject({ kind: "found" });
  expect(await total()).toBe("200");
  expect((await search("two", "offline")).result).toEqual({
    kind: "unavailable",
    message: "Web search is unavailable.",
  });
  expect(await total()).toBe("200");
  expect((await search("three", "empty")).result).toMatchObject({ kind: "found", results: [] });
  await search("three", "empty");
  expect(await total()).toBe("400");

  const fetch = (url: string) =>
    tools.executeTool({ id: url, name: "web_fetch", arguments: { url } }, ctx);
  expect(await fetch("https://example.net/A?Q=%3A")).toMatchObject({
    isError: true,
    result: { kind: "not_given", message: "That address was not given to this chat." },
  });
  expect(dialed).toEqual([]);
  expect((await fetch("HTTPS://EXAMPLE.NET/A?Q=%3a#model")).result).toMatchObject({
    kind: "not_found",
  });
  expect(dialed).toEqual(["https://example.net/A?Q=%3a"]);
  expect(await total()).toBe("400");
});
