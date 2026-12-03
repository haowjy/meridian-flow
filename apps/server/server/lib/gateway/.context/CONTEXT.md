# Gateway wiring

The model gateway itself is the `@meridian-flow/runtime/gateway` entry of the npm package `@meridian-flow/runtime`, built in the
[`meridian-runtime`](https://github.com/haowjy/meridian-runtime) repository: its
[package CONTEXT](https://github.com/haowjy/meridian-runtime/blob/main/src/gateway/.context/CONTEXT.md)
covers the port, adapters, retry, errors, credentials, media and the mock server. This directory is what Flow
chooses and reads from its environment: the model registry and prices, the `FLOW_` keys, the
observability decorator, the dev overrides. To change the package and try it here before it is
published, see [Shared runtime in the root AGENTS.md](../../../../../../AGENTS.md).

## Registry and keys

The registry is built from four files here, and `create-from-env.ts` builds the gateway from it. A bad row fails
when the registry is built, not in the deployment that holds that provider's key. Facts and choices are separate
files because they change for different reasons: a fact changes when a provider does (and carries a source and a
checked date), a choice changes when Flow decides.

- `models-snapshot.json`: the [models.dev](https://models.dev/api.json) rows Flow uses (name, `release_date`,
  limits, input modalities, tool calls, `reasoning_options`, `cost` with `cost.tiers`), in models.dev's own field
  names, under models.dev's provider key, and the date it was taken: each admitted model's maker row and each route's
  host row. Never edit it by hand; `pnpm models:refresh` rewrites it.
- `model-catalog.json` (zod in `model-catalog.ts`): what Flow offers and charges. `defaultModel`,
  `compactionSummarizerModel` (the build fails when either has no `models` entry), and `compaction` (the default
  compaction policy: `budgetTokens`, `outputReserveCeilingTokens`, `wrapUpRoomFraction`); `families`, keyed by its Mars alias (as `meridian mars models aliases` lists them: `opus`, `sonnet`, `fable`, `sol`, `terra`, `luna`,
  `deepseek`, `hydrogen`, `neon`, `haiku`, `hy4-flash`; kept equal by hand, nothing in CI reads Mars, and `flash-lite` is
  the one family Mars has no alias for), each with its `maker` (a models.dev provider key), `match` and `exclude`
  globs (Mars's alias rule) and `tier` (`primary` or `experimental`: presentation only, `GET /api/models` sends it with
  `newest` so the picker lists newest models and tucks experimental ones under "Experimental models"); and `models`,
  the one place a model is admitted: its id is the id its maker gives it, with its `family`, its writer `price`, an
  optional `route`, and an optional partial `compaction` override (`compactionPolicyFor` merges the override over the
  top-level default, honoring `LIVE_TEST_MODEL` in `compose.ts`). The globs only name candidates (the refresh report lists matches with no `models` entry) and
  `exclude` drops dated, deprecated or older-generation ids. `newestInFamily` runs over admitted models only.
- `model-data.json`, read through the zod schema in `model-data.ts` when the registry loads: provider facts. Per provider,
  the wire (`adapter`), `apiKeyEnv`, `baseUrl`, the key models.dev files it under (`modelsDev`, when it is not the
  provider id) and `models`: facts under `"*"` (the provider-wide default) and under exact model ids, an exact id
  winning fact by fact. A fact is `{ value, source, checked, note? }`: `tokenizer`, `promptCache` (`kind` and both
  lifetimes in seconds, null for a provider that documents none), `longCacheWrite` (the long-TTL cache-write multiple
  of the input price: Claude 2x, OpenAI 2.5x), `thinksByDefault`, `maxLinkBytes`, `mediaLimits` (what the provider accepts as media; see the runtime's `placeMedia` and `fitMedia`), `functionCallIds`,
  `projectToolSchema` and `price`, what the host charges when models.dev is wrong (DeepSeek's peak rates). An override
  replaces every rate models.dev lists for its model and is absolute (no multiplier, which would double-charge once
  models.dev catches up). A provider row is needed for every host a route names, and for a maker only when one of its
  models is served without a route; the build fails otherwise. A routed model's maker may be a provider Flow has no account with: `hy4-flash`'s maker is
  `tencent-tokenhub`, the models.dev provider that lists Tencent's own `hy4-flash` id (models.dev has no `tencent`
  provider). It has no row in `model-data.json`, so its host's exact-id entry (`deepinfra`, `tencent/Hy4-flash`) carries the
  tokenizer: `o200k`, because the estimator needs a family whose CJK rate is at or above the model's, and Hy4's own
  published BPE counts about 0.92 tokens per Han character (o200k's rate is 1.1, deepseek's 0.8). The build also fails when an exact model id under `models`
  names no snapshot row, since a misspelled or retired id would silently fall back to the `"*"` facts.

`registry-build.ts` joins them and validates the result (`compileModelRegistry`: the build, `validateModelRegistry`, and the
package's `assertModelsOnWire` over every provider; pure, so the refresh script can compile a snapshot that is not the
committed one). Boot and refresh both call it, so refresh refuses exactly what boot refuses. `registry.ts` compiles
`MODEL_REGISTRY` from the committed snapshot and holds what the gateway and costing read from it.

**Dispatch estimate.** `create-from-env.ts` resolves the request's route against the raw
gateway's model list and default. With `LIVE_TEST_MODEL`, the reservation uses the
override's actual provider, id, tokenizer and limits, not the display alias returned by
discovery. Composition pairs that route with its required writer rate; billed usage uses
the identity reported by the stream.

**Prompt hints.** `promptHints` is an optional map from hint name to
`{ source, checked, note? }` on an exact serving row in `model-data.json`.
Assignments never inherit from a provider's wildcard row or from a routed
model's maker. A route move needs its own evidence decision. Unknown names fail
load; the refresh report lists each hint's probe URL and date. Flow compiles
assignments by canonical model id, separate from gateway `ModelInfo`, the picker
and pricing. Request assembly uses the validated `LIVE_TEST_MODEL` when set
rather than the picker ids shown by the dev proxy. See [hint placement and
activation](../../../domains/runtime/.context/tools.md#facts-and-hints).

**Routing.** A model has one id, its maker's, and chats, Agents, the picker and billing name only that id. A `route`
(`{ host, model }`) says which provider serves it and under what id: the registry gives the gateway one `ProviderConfig`
per host with its models, each with `id` = the canonical id and `providerModelId` = the host's, so request mappers send
the host's id and events, results and errors keep the canonical one. A response's `provider` is the host. The maker's row
gives identity (id, family, picker name, release date, tokenizer); the *endpoint*, the route's host row or the maker
without a route, gives everything the wire depends on (limits, input modalities, reasoning options, tool calls, the
prompt cache descriptor, `projectToolSchema`, `functionCallIds`, `maxLinkBytes`) and the provider cost, because those are
what the host accepts: DeepInfra's output limit is 384,000 where DeepSeek lists 393,216. A `maxOutputTokens` fact in
`model-data.json` replaces the row's limit where the host's real cap differs: the runtime's OpenAI-compatible mapper sends
no `max_tokens`, so DeepInfra applies its own default of 65,536, and that is the registry's value for `deepseek-flash`. A
maker's own row is read only for identity, so a routed model's maker row needs no `cost` or limits. The build fails when a
route's host row and the maker's do not both carry a `release_date`, or carry different ones (an unversioned maker id moves
to a new release on refresh while the host's id stays on the old one, and a route must serve the release the writer picked),
or when a family's globs do not admit a model. There is one route per model and no fallback between hosts, so what a charge cost never depends on which
keys a deployment has; a host's missing key makes its models unavailable, as a maker's does. Switching hosts is editing one
`route`: chats keep their binding, writers pay the same, cache prediction reads the next call cold once (it compares the
response's `provider` as well as its model, and a response with none reads cold), and the charge records the new host's
cost. The cache comparison is provider and model only: a host's endpoint is one adapter and base URL, so changing it is a
provider change, and a wire-model change under one host comes with a new release, where an unversioned id that moves to a
new release is a cold-cache blind spot that `main` already had.

**Stopped replies on DeepInfra.** DeepInfra sends usage only at the end of a stream, so a reply the writer stops comes back with
no usage and is recorded as `missing_usage`: unmetered, a cost to Flow and never to the writer (the existing rule for a stop with no
usage). Direct DeepSeek returned partial usage on a stop, so routing `deepseek-flash` to DeepInfra means stops are no longer
charged. A completed stream with no usage frame is a gap in the runtime's compatible collector, tracked there. A binding that stored an id the registry no longer has (a retired model, or the old DeepInfra id) follows the Agent's
model through `followRemovedModel`.

**Two prices.** The *writer price* is Flow's list price, `price` in `model-catalog.json`: models.dev's `cost` shape,
absolute USD per million tokens, `tiers` with absolute rates, plus `cache_write_long`. The *provider cost* is the host's
snapshot row with `model-data.json`'s facts applied (`price`, and the long cache write derived from `longCacheWrite`),
which is an estimate from list or known rates and not the provider's invoice. The build fails when a writer price does not
set every rate class its host bills (cache read, short and long write, a tier), so a writer is never charged the input rate
for a class the host bills higher. A writer price starts equal to what Flow billed before the catalog and stays put when
hosts change; a change in a provider's cost is reported by the refresh, never applied. Billing prices one usage split on
each schedule with its own tier (`pricing.ts`): writer dollars × the 1.15 margin, rounded up, is the debit; `costUsd` is
writer dollars before margin; the provider cost, host, host model, rates and source go in `pricingSnapshot` (older rows
have none). Writer price tiers bill the catalog's long-context rates whenever a request crosses a provider tier;
compaction thresholds come from `compactionPolicyFor` instead of price tiers.

Billing charges the catalog's writer prices, never live data; a charge's `pricingSnapshot.source` reads `Flow writer price
(model-catalog.json)` and its `providerCost.source` reads `models.dev snapshot <date>`, plus the fact's source for an
overridden price or a derived rate. A snapshot row nothing admits is dropped at the next refresh.

**Names.** `RegisteredModel.displayName` is the picker name: the family alias on the newest model of a family (by
`newestInFamily`), "alias version" on an older one (`fable 5.1`, the version being the first number in models.dev's name,
so two older models can share it). Of those, the shorter id keeps "alias version" and each other is marked with what its
id adds (`fable 5.1 20261201`): a name once shown never changes when a sibling arrives. Picker names are unique: the
build fails, naming the models, on two offerings with the same name.
An entry in an Agent file's `models` may be a picker name: `resolveModelName` turns a family alias into its newest available
model and an "alias version" into that model; an id stays as written. `modelFor(gateway)` resolves
a supplied name without substituting the default. With no argument it returns the host default.
`GET /api/models` sends an `aliases` object mapping those picker names (including versioned names)
to IDs. Only offered models resolve by name; an unavailable model can still have a row in `models`
but does not appear in `aliases`.
`chooseAgentModel` in the packages domain decides when to use that default: after the eligible names in the Agent's list. If there is no fallback, an unavailable
name still gets a reason. Chat creation, the catalog and spawn use the same selection rule. A
binding stores the id and keeps the name used to choose it for entry matching; a picker override stays on the selected ID
and uses its row name if the Agent lists it. A running chat keeps its model while offered.
`followRemovedModel` resolves a replacement for a retired model in a saved Agent binding,
including on named child threads. At compaction `refreshBinding` resolves the
primary Agent's list again. The writer's explicit model pick stays in the chat's overrides.

Provider keys are read only from `FLOW_`-prefixed variables (`FLOW_ANTHROPIC_API_KEY`,
`FLOW_DEEPINFRA_API_KEY`, …), never the vendors' unprefixed names. The owner's machine sets the unprefixed
keys for local subscriptions, and Flow must not bill those.
Each provider's key goes in `ProviderConfig.auth` as `{ apiKey }`; Flow sets no per-call `GenerateRequest.auth`.

Model facts come from models.dev through the snapshot; a provider's API docs are only for what models.dev lacks, which
`model-data.json` holds. Nothing fetches models.dev at run time.

**Refreshing.** `pnpm models:refresh` (`apps/server/scripts/models-refresh.ts`, network, outside `pnpm check`) fetches
models.dev, rewrites the snapshot to the admitted makers' rows and route host rows, and prints the report: family matches
with no `models` entry (candidates, with their price), admitted models models.dev no longer lists, every provider price
change as old → new, cache rates models.dev dropped, limit, modality, reasoning and cache changes, writer price × margin
against provider cost at every breakpoint of both schedules (a negative margin is listed on its own and is reported, not
refused: subsidizing a model can be deliberate), the prices Flow overrides beside models.dev's, the derived long-TTL
cache-write prices, and a "Not from models.dev" section listing each `model-data.json` fact with its source, checked date and
note (marked **re-check** after 90 days). It refuses to write when the new snapshot would not compile, with the same errors as boot. A person runs it on a
branch, reads the report, and opens a PR; no charge changes from a refresh, because a writer price changes only in
`model-catalog.json`. `--dry-run` is report mode: it leaves the snapshot alone, and a snapshot that would not build becomes
a report section instead of an error. Nothing runs it on a
schedule: the owner dropped the daily check.

The model-request debug capture (`domains/runtime/model-request-debug/build-record.ts`) copies named
request fields, so `GenerateRequest.auth` and any field the package adds later stay out of it.

## Retry and deadlines

The package retries and times out each attempt (stall timer, absolute ceiling). `MODEL_CALL_STALL_MS` and
`MODEL_CALL_TIMEOUT_MS` override its defaults (`DEFAULT_ATTEMPT_STALL_MS`, `DEFAULT_ATTEMPT_CEILING_MS`)
through `defaultGatewayOptions` in `providers.ts`; 0 disables either.

## Instrumentation

`instrumented-gateway.ts` wraps the production-composed gateway once. It emits lifecycle records keyed by
`gatewayCallId`; request capture is a separate bounded debug port and never enters EventSink, thread
snapshots, journal rows, or JSONL.

## Cache, prices and reasoning rows

How the package models cache lifetimes, retention, cache-write billing, tiers, reasoning resolution and tool-schema
envelopes is in its [CONTEXT](https://github.com/haowjy/meridian-runtime/blob/main/src/gateway/.context/CONTEXT.md).
This section is the values `model-data.json` holds for cache and prices.

A provider lists offerings `{ model, writerPrice, providerCost, promptCache }`: what an endpoint caches and charges belongs to the
host serving the model (DeepSeek uses the Anthropic adapter and caches differently). A model's `promptCache`
fact is its full descriptor, from its own entry or the provider's `"*"` entry; there are no defaults to merge over.
Lifetimes are the provider's real values and no code names one.

`validateModelRegistry` runs in `compileModelRegistry` and throws on: lifetimes not both set or both null; a long
lifetime shorter than the short one; two lifetimes with `cache_write` but no `cache_write_long`; and writer price tiers
that do not ascend or do not all sit below the context window; a writer price or provider cost with a rate that is not a
finite non-negative number, or provider tiers that do not ascend. A `model-data.json` price override must set every cache
class models.dev bills for the row.

| Provider (`"*"` entry) | kind | short | long |
| --- | --- | --- | --- |
| Anthropic (Claude) | explicit | 5m | 1h |
| OpenAI (GPT-5.6+) | automatic | 30m | 12h (the shortest option of at least 1 hour, sent as `prompt_cache_options.ttl`; the 30m default is never sent) |
| DeepSeek | automatic | 1h | 1h (lower bound of its documented "a few hours to a few days"; an estimate) |
| DeepInfra | automatic | 1h | 1h (copied from DeepSeek for the same model; a measured hit, not a lifetime) |
| Gemini | automatic | null | null |

Flow sets `promptCacheRetention` by thread kind so the cached prefix never varies mid-thread: `long` for primary
threads, `short` for subagents, `none` for the rolling summarizer (OpenAI still keeps its 30m default; Flow can't
turn it off).

Claude and GPT-5.6+ rows carry both write rates through `longCacheWrite` (Claude 1.25x input short, 2x long; OpenAI 1.25x short, 2.5x long).
OpenAI GPT-5.6+ writer prices carry a 272K tier of absolute rates: the whole request at 2x input and cache, 1.5x output
above it. The snapshot has no effective dates; a `price` fact's report line says to delete it
once models.dev lists the rate.

Each model row's `reasoning: { efforts, thinksByDefault? }` lists the levels models.dev gives in `reasoning_options`, as
they are, adding `none` (first) when the model has a `toggle` and does not list it. Nothing filters them against a
list: the gateway is built with Mars's ladder (`reasoningLevels: effortLevels()`) and ranks by it only to settle a
level the model lacks (`resolveReasoning`, also what the picker runs). `none` in `efforts` means the model can switch
reasoning off. Claude Opus 5.5, Sonnet 5.5 and Fable 5.1 have no toggle, so `thinking: disabled` and `budget_tokens` are
a 400 on them, and no registered model gets a thinking budget. DeepSeek rows declare `reasoning.thinksByDefault` (a
`model-data.json` fact, not inferred from `none`), the Anthropic models `projectToolSchema`, and every Gemini model (Hydrogen, through the
Gemini `"*"` row) `functionCallIds`.

Every model declares a tokenizer family with no fallback. No request sets an output limit; compaction
subtracts `outputReserveTokens(model, policy.outputReserveCeilingTokens)` (capped at 65,536 by default) once
from both the compaction budget and the provider context window (`hardFitLimitTokens`).

Thread Agent bindings retain their resolved model selection. A retired or unregistered stored model fails route
resolution before provider dispatch; no local-data remapping or compatibility alias is allowed.

## Dev mock and `MOCK_MODEL_RESPONSE`

With no provider key, or `MODEL_PROVIDER=mock`, `createGatewayFromEnv` starts the package's in-process mock
server. In production it refuses instead whenever the registry's default model has no key: the error names the host and
its key variable (`FLOW_DEEPINFRA_API_KEY` for `deepseek-flash`), or `MODEL_PROVIDER=mock` when that is the cause. `MOCK_MODEL_RESPONSE` is a JSON default response for it (tool-free; the same content and pacing
fields as a script step, never `times`). Controls and fixtures:
[debugging guide](../../../../../../docs/debugging.md#mock-provider-responses). Recipe:
[rich mock provider](qa/mock-provider.md).

## LIVE_TEST_MODEL (dev and staging)

`LIVE_TEST_MODEL=<registry model id>` sends every gateway call to that model, whatever the request, chat
binding or Agent names. `createGatewayFromEnv` validates it (known id, provider key set), refuses it in
production (a staging deploy must set `APP_ENV=staging`), and wraps the gateway once
(`live-test-model.ts`). The wrapper rewrites the request's model and lists every registry id, keyed or not,
with the override's facts, because availability checks, compaction, media placement and the tokenizer look
models up by the stored id. Stored bindings, Agent files and the catalog still show the model they name, and
`getDefaultModel()` stays the real default, so seeding never records the override. Requests and the debug
preview share a lookup from `compose.ts` that takes prompt hints from the override model. Cache prediction is the
exception for loop and summarizer diagnostics: a chat bound to another model reads cold
(`model_changed`), because its stored responses name the routed model, so its summaries take the rolling path.
The pre-send swap preview compares the effective dispatch route and uses that route's writer prices.
Costing prices the provider and model the response reports. The name has no `FLOW_` prefix because it is not a provider key.
