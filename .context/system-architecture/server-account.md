# Server: account

The domains about the writer's account and the operator. Back to the [server](server.md).

```mermaid
flowchart LR
  billing["billing<br/><small>the credit ledger and the Stripe gateway</small>"]:::domain
  preferences["preferences<br/><small>account settings</small>"]:::domain
  mcp["mcp<br/><small>connections to MCP servers</small>"]:::domain
  providers["providers<br/><small>per-writer AI provider credentials and routing</small>"]:::domain
  observability["observability<br/><small>events and failures, sanitized</small>"]:::domain
  telemetry["telemetry<br/><small>product telemetry sink (PostHog / noop)</small>"]:::domain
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
  browser -->|"saves, checks, routes and removes AI provider keys"| providers
  providers -->|"keeps encrypted keys and routing per account"| postgres
  conversation -->|"reads active route and decrypts key at exec time"| providers
  providers -.->|"asks whether the writer has an active subscription"| billing
  conversation -->|"emits events"| observability
  browser -->|"posts client batches to /api/m/e"| telemetry
  note1["Every group sends events here, not only conversation. observability sanitizes them before any log or sink, so writer text stays out of logs."]:::note
  note1 -.- observability
```

## billing

Stripe gateway and the credit ledger.

Credit lots and the ledger are the entitlement authority; do not add a subscription store.

- Kind: domain
- Machines: [Stripe refund status](../../apps/server/server/domains/billing/.context/state-machines.md)
- Paths: `apps/server/server/domains/billing`
- Docs: [CONTEXT](../../apps/server/server/domains/billing/.context/CONTEXT.md), [AGENTS](../../apps/server/server/domains/billing/AGENTS.md)

## preferences

Account settings.

- Kind: domain
- Paths: `apps/server/server/domains/preferences`

## mcp

A writer's connections to remote MCP servers.

Active chats learn changed tools by hidden updates, without replacing baked declarations.

- Kind: domain
- Paths: `apps/server/server/domains/mcp`
- Docs: [CONTEXT](../../apps/server/server/domains/mcp/.context/CONTEXT.md)
- Machines: [connection status](../../apps/server/server/domains/mcp/.context/state-machines.md)

## providers

A writer's own external AI provider credentials and per-provider routing.

Sole owner of `provider_credentials` and `provider_routing`; decrypts API keys only at model-call execution time.

- Kind: domain
- Paths: `apps/server/server/domains/providers`
- Docs: [CONTEXT](../../apps/server/server/domains/providers/.context/CONTEXT.md)
- Machines: [provider credential status](../../apps/server/server/domains/providers/.context/state-machines.md)

## observability

Sanitized diagnostics.

- Kind: domain
- Paths: `apps/server/server/domains/observability`
- Docs: [CONTEXT](../../apps/server/server/domains/observability/.context/CONTEXT.md)

## telemetry

Product telemetry sink (PostHog when `FLOW_POSTHOG_API_KEY` is set, no-op otherwise). Separate from `observability`, with zero imports from other domains.

- Kind: domain
- Paths: `apps/server/server/domains/telemetry`

## browser

The writer's browser tab.

- Kind: context
- See: [browser](system.md#browser)

## stripe

Stripe: checkout and a webhook.

- Kind: context
- See: [stripe](system.md#stripe)

## postgres

The one database.

- Kind: context
- See: [postgres](system.md#postgres)

## conversation

Chat turns and the model.

- Kind: context
- See: [conversation](server.md#conversation)
