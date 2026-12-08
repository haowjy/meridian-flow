# Web tools

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [provider wiring](../create-from-env.ts)
- [web content boundary](../content.ts)
- [runtime injection](../../compose.ts)

The runtime package owns HTTP, provider fallbacks and extraction; Flow owns
[tool policy](../../../domains/runtime/.context/tools.md#web-tools), credits and stored results.

- Blank provider lists disable hosted providers. Missing keys skip them; unknown names
  fail boot. Direct fetch honors robots.txt and shares the public-address dispatcher
  with MCP and image proxy. Keep search strings, addresses and response bodies out of
  provider logs; the provider cost estimate is separate from the writer's charge.
- Search reserves from the model balance and charges only once result addresses
  are recorded (even for zero hits); an unavailable or unrecorded result settles
  at zero, and fetch has no separate charge ([Web search and fetch](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/web-search-and-fetch.md#a-search-costs-a-flat-02-credits)).
- A selector reuses the chat's stored Markdown snapshot; a full fetch refreshes it.
  Select blocks from the source without reprinting tables or links. Keep PDF and image
  bytes in chat media rather than giving the model the source URL. Where native PDF is
  unavailable, use page text without figures. Work purge removes the chat's copies.
