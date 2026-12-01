# Web tools

`create-from-env.ts` composes search and fetch from `@meridian-flow/runtime/web`.
Flow owns the tool policy, credits and stored results; the package owns HTTP,
provider fallback, cooldowns, robots.txt and extraction.

- `FLOW_WEB_SEARCH_PROVIDERS` defaults to `tinysearch,deepseek,parallel,exa`.
  `FLOW_WEB_FETCH_FALLBACKS` defaults to `tinyfetch,exa`; it can also name
  `parallel`. A blank list disables its hosted providers. A misspelling stops
  boot. Missing keys skip those providers and log which key to set; development
  and tests with no keyed search provider use the empty-results fake.
- Direct requests honor robots.txt with the package's 24-hour cache and use the
  same public-address dispatcher and HTTP/1.1 settings as MCP and the image
  proxy. Direct reads come before hosted fetches. Logs record attempt timings
  and failure classes without queries, addresses or provider response bodies.
  For a found search, the adapter also logs the provider, result count and
  estimated provider cost, independent of the writer's charge.
- Search reserves against the same balance as a model call and settles by
  response and tool call ID. A found search costs 200 millicredits once its
  result addresses are recorded, even if there are no hits. An unavailable
  search or one whose addresses could not be recorded settles at zero; fetch
  adds no tool charge.
- `content.ts` stores a snapshot per thread, canonical address and view. The
  metadata and Markdown share one object under `chat-media/<threadId>/web/`;
  a selector reuses it, and a full fetch refreshes it. The Work purge removes
  the prefix. The static reader selects Markdown source blocks rather than
  printing parsed documents back out, so tables and URLs keep their spelling.
- PDF and image bytes are copied under the same chat media prefix. Web media
  always has a chat copy; only its signed link or bytes reach the model. The
  PDF conversion worker counts pages and extracts text and links. Where the
  model's media rules rule out native PDF, the tool returns paged text without
  figures. Images use the existing preview path when a WebP is needed.

The [runtime tool contract](../../../domains/runtime/.context/tools.md#web-tools)
says what counts as a given address.
