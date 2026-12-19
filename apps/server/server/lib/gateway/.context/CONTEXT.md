# Gateway wiring

## Start here

- [provider setup](../create-from-env.ts)
- [model mapping](../registry-build.ts)
- [call records](../instrumented-gateway.ts)
- [offered models](../model-catalog.ts)

Flow owns model selection, writer pricing, environment and observability. The
[runtime gateway](https://github.com/haowjy/meridian-runtime/blob/main/src/gateway/.context/CONTEXT.md)
owns the gateway protocol, provider adapters and retry machinery. To try an unpublished
change, see [Shared runtime](../../../../../../AGENTS.md).

## Registry and keys

- Put provider facts in the models.dev snapshot and dated overrides in [`model-data.json`](../model-data.json);
  put Flow's choices in [`model-catalog.json`](../model-catalog.json). Don't edit the snapshot by hand. Run
  `pnpm models:refresh --dry-run` to see candidates, cost gaps and facts to recheck;
  `pnpm models:refresh` writes a snapshot only if it builds like at boot. Nothing
  fetches models.dev in the running server. A refresh never changes writer rates.
- Family globs select candidates, not offerings. Keep them aligned with Mars aliases by
  hand; CI does not read Mars. The admitted model's maker ID is stable across host switches.
  A route uses the host's wire ID, constraints and costs; the maker supplies identity.
  Both rows need matching release dates because an unversioned maker ID can advance while
  a host's route still serves the earlier release. No fallback to another host: a missing Flow
  key makes the model unavailable on Flow credits (writers with their own key can still run it),
  rather than making cost depend on deployed keys.
- Exact facts override provider defaults by field. A price override is a full schedule
  rather than a multiplier, which could double-charge when the snapshot catches up.
  Prompt hints apply only to the exact serving row, never its wildcard or routed maker;
  moving a route requires fresh evidence. See [hint placement](../../../domains/runtime/.context/tools.md#facts-and-hints).
- Gateway keys use `FLOW_`, never vendor defaults: the owner's unprefixed keys are for
  local subscriptions. Don't put provider auth into call inputs or request debug records.
- The picker and Agent aliases resolve to offered IDs. A running chat keeps its ID while
  offered. Replacement for a retired saved Agent binding belongs to `followRemovedModel`,
  not an alias in the gateway. Compaction can re-read the Agent list without dropping a
  writer's explicit override.

## Retry and deadlines

The package owns per-attempt stall and ceiling timers. `MODEL_CALL_STALL_MS` and
`MODEL_CALL_TIMEOUT_MS` override them; zero disables the corresponding timer.

## Instrumentation

Debug request capture has its own bounded port and copies named fields so auth
and newly added fields never leak into events, journal, snapshots or JSONL.

## Cache and cost

Charge the writer schedule and record the serving host's estimated cost separately.
Tier each calculation by its own schedule; compaction uses its own policy rather than
a price breakpoint. Keep writer rates stable on route moves. DeepInfra enables `continuous_usage_stats` so stopped or stalled streams settle real provider
usage once a chunk arrives. When a stopped call after dispatch or a mid-stream failure with
partial output lacks provider usage, Flow estimates request input plus streamed output tokens
(or output tokens only when Anthropic already reported exact input/cache counts on
`message_start`), charges that estimate, and marks the row `price_source = 'estimated'`.
Pre-response errors and stalls with no partial output produce no `GenerateResult` and remain
uncharged (`0`).
Host changes start cold because prefix cache prediction compares provider as well as
model. Cache retention is chosen by thread kind so the cached prefix doesn't vary on
each request. The provider can keep a default cache even when Flow asks for none.

Wire limits are the serving endpoint's effective limits, including defaults it applies
when the mapper sends no output cap. Every model needs a tokenizer family; for a hosted
model without the maker's tokenizer, choose an estimate that doesn't undercount its
probed CJK rate.

## Development and staging

Without provider keys, or with `MODEL_PROVIDER=mock`, development can use the in-process
mock. Production needs the configured default model's key and never runs the mock.
See [default mock responses](../../../../../../docs/debugging.md#mock-provider-responses)
and the [mock probe](qa/mock-provider.md).

`LIVE_TEST_MODEL` sends every call to a validated, keyed model without changing stored
bindings or the seed default. The gateway advertises the override's capabilities under
stored IDs so media and compaction don't use the named model's limits. Reserve and price
by the effective dispatch route; actual usage names the host and model from the stream.
Use the override's prompt hints. Loop and summarizer cache diagnostics may read cold
when the binding and dispatched ID differ. Production forbids this override.
