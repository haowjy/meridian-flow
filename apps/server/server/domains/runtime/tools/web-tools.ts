import type { ThreadId } from "@meridian/contracts/runtime";
import type { WebFetchResult, WebSearchResult } from "@meridian/contracts/threads";
import { z } from "zod";
import { canonicalWebAddress } from "../../../shared/web-address.js";
import { WEB_SEARCH_MILLICREDITS } from "../../billing/domain/billing-config.js";
import type { BillingUsagePolicy } from "../../billing/domain/usage-policy.js";
import type { ThreadRepository } from "../../threads/index.js";
import type { GivenAddresses, WebContentPort, WebPort } from "../ports/web.js";
import { modelToolSchema } from "./model-tool-schema.js";
import type { ToolHandlerContext, ToolRegistration } from "./types.js";

const searchInput = z.strictObject({
  query: z.string().trim().min(1).max(2048),
  site: z
    .string()
    .trim()
    .min(1)
    .max(253)
    .optional()
    .describe("Restrict results to this site's hostname."),
  recency: z.enum(["day", "week", "month", "year"]).optional(),
});
const blockNumber = z.int().positive();
const fetchInput = z
  .strictObject({
    url: z.string().min(1),
    view: z.enum(["main", "whole"]).optional(),
    section: z.string().min(1).optional().describe("Heading slug from the outline."),
    range: z
      .union([blockNumber, z.tuple([blockNumber, blockNumber])])
      .optional()
      .describe("A 1-based Markdown block number or inclusive [start, end] range."),
    find: z.string().min(1).optional().describe("Read the Markdown blocks that contain this text."),
  })
  .refine(
    ({ section, range, find }) =>
      [section, range, find].filter((value) => value !== undefined).length <= 1,
    "Choose at most one of section, range, or find.",
  );

const FETCH_FAILURES = {
  not_found: "The page was not found.",
  too_large: "The page or file exceeds the size limit.",
  unreachable: "The site could not be reached.",
  bot_check: "The site asks for proof that a human is visiting.",
  no_text: "The page did not contain readable text.",
  aborted: "The fetch stopped before it finished.",
  unsupported: "This file type cannot be read.",
} as const;

const FETCH_REFUSALS = {
  robots: "The site's robots.txt does not allow this fetch.",
  http: "The site did not allow this fetch.",
  address: "The address is not public.",
} as const;

const foundOrError = (output: WebSearchResult | WebFetchResult) =>
  output.kind === "found" || output.kind === "page" || output.kind === "file"
    ? output
    : { isError: true as const, output };

const text = (value: string) => ({ type: "text" as const, text: value });

export function createWebToolRegistrations(deps: {
  web: WebPort;
  given: GivenAddresses;
  content: WebContentPort;
  threads: Pick<ThreadRepository, "findById">;
  billing: Pick<BillingUsagePolicy, "reserve">;
  searched(provider: string, resultCount: number, threadId: string): void;
}): ToolRegistration[] {
  return [
    {
      source: "core",
      definition: {
        type: "function",
        name: "web_search",
        description:
          "Search the public web. Returns up to ten results; use web_fetch to read a result.",
        inputSchema: modelToolSchema(searchInput),
      },
      input: searchInput,
      historyKind: "routine",
      renderResult(result) {
        const search = result as unknown as WebSearchResult;
        if (search.kind !== "found") return [text(search.message)];
        const list = search.results.map(({ title, url, snippet, published }, i) =>
          [`${i + 1}. ${title}`, url, published, snippet].filter(Boolean).join("\n"),
        );
        return [text(`Web search: ${search.query}\n\n${list.join("\n\n") || "No results."}`)];
      },
      execution: {
        type: "server",
        async handler(input: unknown, ctx: ToolHandlerContext) {
          const request = input as z.output<typeof searchInput>;
          const { responseIdentity, toolCallId } = ctx;
          if (!responseIdentity || !toolCallId)
            throw new Error("A web search needs the model response that called it");
          const thread = await deps.threads.findById(ctx.threadId as ThreadId);
          if (!thread) throw new Error(`Thread not found: ${ctx.threadId}`);
          const settle = await deps.billing.reserve(
            {
              userId: thread.userId,
              rootThreadId: thread.rootThreadId,
              threadId: thread.id,
              turnId: ctx.turnId,
              usageEventId: `web-search:${responseIdentity.modelResponseId}:${toolCallId}`,
            },
            BigInt(WEB_SEARCH_MILLICREDITS),
            ctx.signal,
          );
          if (!settle)
            return foundOrError({
              kind: "credits_exhausted",
              message: "Your credits are used up; add credits before searching the web.",
            });

          let charge = "0";
          try {
            const outcome = await deps.web.search({ ...request, count: 10 }, ctx.signal);
            if (outcome.kind === "unavailable")
              return foundOrError({
                kind: "unavailable",
                message: "Web search is unavailable.",
              });
            charge = WEB_SEARCH_MILLICREDITS;
            const results = outcome.results
              .slice(0, 10)
              .map(({ title, url, snippet, published }) => ({
                title,
                url,
                snippet,
                ...(published === undefined ? {} : { published }),
              }));
            deps.searched(outcome.provider, results.length, thread.id);
            await deps.given.add(
              thread.id,
              results.map(({ url }) => url),
            );
            return { kind: "found", query: request.query, results } satisfies WebSearchResult;
          } finally {
            await settle(charge);
          }
        },
      },
    },
    {
      source: "core",
      definition: {
        type: "function",
        name: "web_fetch",
        description:
          "Read a public web address from the writer, web search, a fetched source, or a connection reply. Use section, range, or find to read part of a long page.",
        inputSchema: modelToolSchema(fetchInput),
      },
      input: fetchInput,
      historyKind: "routine",
      renderResult(result) {
        const fetch = result as unknown as WebFetchResult;
        if (fetch.kind === "page") {
          const header = [fetch.title, fetch.finalUrl, `Read as: ${fetch.readAs} · ${fetch.readAt}`]
            .filter(Boolean)
            .join("\n");
          return [text(`${header}\n\n${fetch.text}`)];
        }
        if (fetch.kind === "file") {
          const header = `${fetch.name}: ${fetch.mediaType}, ${fetch.sizeBytes} bytes${fetch.pageCount === undefined ? "" : `, ${fetch.pageCount} pages`}\n${fetch.finalUrl}`;
          return [
            text(fetch.text ? `${header}\n\n${fetch.text}` : header),
            ...(fetch.media ? [fetch.media] : []),
          ];
        }
        return [text(fetch.message)];
      },
      execution: {
        type: "server",
        async handler(input: unknown, ctx: ToolHandlerContext) {
          const { url, view = "main", ...selection } = input as z.output<typeof fetchInput>;
          const canonical = canonicalWebAddress(url);
          const address = canonical && (await deps.given.find(ctx.threadId, canonical));
          if (!address)
            return foundOrError({
              kind: "not_given",
              message: "That address was not given to this chat.",
            });

          if (selection.section || selection.range || selection.find) {
            const snapshot = await deps.content.get(ctx.threadId, address, view);
            if (snapshot) return foundOrError(deps.content.page(snapshot, selection));
          }
          const outcome = await deps.web.read(address, { view }, ctx.signal);
          ctx.signal.throwIfAborted();
          switch (outcome.kind) {
            case "page": {
              const snapshot = {
                source: {
                  url: address,
                  finalUrl: outcome.finalUrl,
                  ...(outcome.title ? { title: outcome.title } : {}),
                  readAs: outcome.readAs,
                  readAt: new Date().toISOString(),
                },
                markdown: outcome.markdown,
              };
              await deps.content.put(ctx.threadId, address, view, snapshot);
              await deps.given.add(ctx.threadId, [...outcome.links, ...outcome.imageUrls]);
              return foundOrError(deps.content.page(snapshot, selection));
            }
            case "file": {
              const { result, addresses, snapshot } = await deps.content.file(
                ctx.threadId,
                address,
                outcome,
                ctx.model,
                selection,
              );
              ctx.signal.throwIfAborted();
              if (snapshot) await deps.content.put(ctx.threadId, address, view, snapshot);
              await deps.given.add(ctx.threadId, addresses);
              return foundOrError(result);
            }
            case "refused":
              return foundOrError({
                kind: "refused",
                reason: outcome.reason,
                message: FETCH_REFUSALS[outcome.reason],
              });
            case "unsupported":
              return foundOrError({
                kind: "unsupported",
                mediaType: outcome.mediaType,
                message: FETCH_FAILURES.unsupported,
              });
            default:
              return foundOrError({ kind: outcome.kind, message: FETCH_FAILURES[outcome.kind] });
          }
        },
      },
    },
  ];
}
