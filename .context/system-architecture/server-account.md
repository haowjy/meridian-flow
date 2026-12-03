# Server: account

The domains about the writer's account and the operator. Paying for credits: the browser starts a checkout (1), `billing` creates a Stripe session (2), Stripe reports payment, refund and subscription-end events (3), and `billing` records refund facts and reconciles credit lots in Postgres (4). The runtime reserves in-flight calls against those lots and settles reported usage. Back to the [server](server.md).

```mermaid
flowchart LR
  billing["billing<br/><small>the credit ledger and the Stripe gateway</small>"]:::domain
  preferences["preferences<br/><small>account settings</small>"]:::domain
  mcp["mcp<br/><small>connections to MCP servers</small>"]:::domain
  observability["observability<br/><small>events and failures, sanitized</small>"]:::domain
  browser["browser<br/><small>the writer's tab</small>"]:::context
  stripe["stripe<br/><small>payments</small>"]:::context
  postgres["postgres<br/><small>the one database</small>"]:::context
  conversation["conversation<br/><small>chat turns</small>"]:::context
  browser -->|"1. starts a checkout"| billing
  billing -->|"2. creates a checkout session"| stripe
  stripe -->|"3. reports payment, refunds and subscription ends"| billing
  billing -->|"4. records refunds and reconciles credit lots"| postgres
  conversation -->|"reserves each model call and settles usage"| billing
  browser -->|"reads and saves settings"| preferences
  preferences -->|"keeps settings per account"| postgres
  browser -->|"adds, checks and removes connections"| mcp
  mcp -->|"keeps connections, encrypted tokens and call records"| postgres
  conversation -->|"lists a chat's connections in its prompt, calls their tools"| mcp
  conversation -->|"emits events"| observability
  note1["Every group sends events here, not only conversation. observability sanitizes them before any log or sink, so writer text stays out of logs."]:::note
  note1 -.- observability
```

## billing

Stripe gateway and the credit ledger.

Credit lots are consumed first in, first out; `consume_credit_lots_fifo` is the idempotency authority. Entitlement comes from unexpired lots: do not add a subscription store.

- Kind: domain
- Machines: [Stripe refund status](../../apps/server/server/domains/billing/.context/state-machines.md)
- Paths: `apps/server/server/domains/billing`
- Docs: [CONTEXT](../../apps/server/server/domains/billing/.context/CONTEXT.md), [AGENTS](../../apps/server/server/domains/billing/AGENTS.md)

## preferences

Account settings.

Per-account preferences.

- Kind: domain
- Paths: `apps/server/server/domains/preferences`

## mcp

A writer's connections to remote MCP servers.

Account- and project-level connections, their pinned tools, encrypted tokens and a stored status that a check keeps current. A bake advertises only callable connection tools. Open chats learn tool and pin changes through hidden updates instead of rebuilding the declaration array. Direct calls and `mcp_describe`, `mcp_call` and `mcp_run` (a script on the QuickJS runner) reach them; every call leaves a record. One MCP client per process, on the public-address dispatcher.

- Kind: domain
- Paths: `apps/server/server/domains/mcp`
- Docs: [CONTEXT](../../apps/server/server/domains/mcp/.context/CONTEXT.md)
- Machines: [connection status](../../apps/server/server/domains/mcp/.context/state-machines.md)

## observability

Events and failures, sanitized before any sink.

Every event passes the allowlist in `safe-event.ts` before the one output, `EventSink`. This is how writer text stays out of logs.

- Kind: domain
- Paths: `apps/server/server/domains/observability`
- Docs: [CONTEXT](../../apps/server/server/domains/observability/.context/CONTEXT.md)

## browser

The writer's browser tab.

Holds the HTTP client, the thread socket and the Loro socket.

- Kind: context
- See: [browser](system.md#browser)

## stripe

Stripe: checkout and a webhook.

Credit grants arrive by webhook.



- Kind: context
- See: [stripe](system.md#stripe)

## postgres

The one database.

Every domain's tables.

- Kind: context
- See: [postgres](system.md#postgres)

## conversation

Chat turns and the model.

The group of `runtime`, `threads`, `notices` and `packages`.

- Kind: context
- See: [conversation](server.md#conversation)
