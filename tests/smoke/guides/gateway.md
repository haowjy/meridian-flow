# Model gateway smoke guide

End-to-end checks for the gateway (`@meridian-flow/runtime/gateway`, built from env in `apps/server/server/lib/gateway`) via the smoke mini-server (`tests/smoke/server.ts`).

## Prerequisites

**Environment** (repo-root `.env`; loaded automatically by the server):

| Variable | Required | Notes |
|----------|----------|-------|
| `FLOW_DEEPINFRA_API_KEY` | Optional | Enables live `deepseek-flash` scenarios: DeepInfra serves it |
| `FLOW_ANTHROPIC_API_KEY` | Optional | Live Anthropic scenarios (§8) |
| `FLOW_OPENAI_API_KEY` | Optional | Live OpenAI scenarios (§9) |
| `FLOW_GEMINI_API_KEY` | Optional | Enables live Gemini scenarios |
| `MODEL_PROVIDER` | Optional | Set to `mock` to force in-process mock even if keys exist |
| `PORT` | Optional | Fixed listen port; default is OS-assigned ephemeral |

**Start the server** (from repo root):

```bash
pnpm exec tsx tests/smoke/server.ts
```

Note the printed URL, e.g. `http://127.0.0.1:38421`. For curls below:

```bash
export PORT=38421   # replace with your port
export BASE="http://127.0.0.1:${PORT}"
```

**Message format:** `content` is always `ContentPart[]` (array of parts), never a bare string.

---

## 1. Health check

**Description:** Verify the server is up, providers are registered, and a default model is advertised.

```bash
curl -sS "${BASE}/health" | jq .
```

**Example response:**

```json
{
  "status": "ok",
  "providers": ["mock"],
  "defaultModel": "mock-llm-v1"
}
```

**Pass:** HTTP 200; `status` is `"ok"`; `providers` is a non-empty array; `defaultModel` is a non-empty string.

**Fail:** Non-200, empty `providers`, or missing `defaultModel`.

---

## 2. Mock fallback (no real API keys)

**Description:** With no real provider keys (or `MODEL_PROVIDER=mock`), the server starts an in-process OpenAI-compatible mock. Proves the adapter pipeline without external network.

**Setup:** Ensure provider API keys are unset or dev placeholders (`dev-*`). Restart the server.

```bash
curl -sS "${BASE}/health" | jq .
```

**Example response:**

```json
{
  "status": "ok",
  "providers": ["mock"],
  "defaultModel": "mock-llm-v1"
}
```

**Pass:** `providers` contains `"mock"` only (or includes `"mock"` when no other providers configured).

**Fail:** Health fails or no mock provider when keys are absent.

---

## 3. Non-streaming generate

**Description:** Single-shot completion via `POST /generate`.

```bash
curl -sS -X POST "${BASE}/generate" \
  -H 'Content-Type: application/json' \
  -d '{
    "messages": [
      { "role": "user", "content": [{ "type": "text", "text": "Say hello in one short sentence." }] }
    ]
  }' | jq .
```

**Example response:**

```json
{
  "content": [{ "type": "text", "text": "Mock response to: Say hello in one short sentence." }],
  "toolCalls": [],
  "finishReason": "end_turn",
  "usage": { "inputTokens": 12, "outputTokens": 18 },
  "model": "mock-llm-v1",
  "provider": "mock"
}
```

**Pass:** HTTP 200; `content` includes at least one `"type": "text"` part; `finishReason` present; `usage.inputTokens` and `usage.outputTokens` > 0; `model` and `provider` set.

**Fail:** Non-200 or missing fields above.

---

## 4. SSE streaming

**Description:** Stream events over Server-Sent Events via `POST /stream`.

```bash
curl -sS -N -X POST "${BASE}/stream" \
  -H 'Content-Type: application/json' \
  -d '{
    "messages": [
      { "role": "user", "content": [{ "type": "text", "text": "Stream a brief greeting." }] }
    ]
  }'
```

**Example output (truncated):**

```
data: {"type":"start","model":"mock-llm-v1","provider":"mock"}

data: {"type":"text.delta","text":"Mock"}

data: {"type":"text.delta","text":" response"}

data: {"type":"end","result":{"content":[...],"finishReason":"end_turn","usage":{"inputTokens":10,"outputTokens":15},"model":"mock-llm-v1","provider":"mock",...}}
```

**Pass:** Lines begin with `data: `; JSON parses; includes `start` and at least one `text.delta`; final event is `end` with `result.usage.outputTokens` > 0.

**Fail:** No SSE lines, missing `start`/`text.delta`, or stream ends without `end`.

---

## 5. Tool calling

**Description:** Function tool with `toolChoice: "required"` returns a tool call.

```bash
curl -sS -X POST "${BASE}/generate" \
  -H 'Content-Type: application/json' \
  -d '{
    "messages": [
      { "role": "user", "content": [{ "type": "text", "text": "What is the weather in San Francisco?" }] }
    ],
    "tools": [
      {
        "type": "function",
        "name": "get_weather",
        "description": "Get current weather for a location",
        "inputSchema": {
          "type": "object",
          "properties": { "location": { "type": "string" } },
          "required": ["location"]
        }
      }
    ],
    "toolChoice": "required"
  }' | jq .
```

**Example response:**

```json
{
  "content": [],
  "toolCalls": [
    {
      "id": "call_abc",
      "name": "get_weather",
      "arguments": { "location": "San Francisco" }
    }
  ],
  "finishReason": "tool_use",
  "usage": { "inputTokens": 20, "outputTokens": 12 },
  "model": "mock-llm-v1",
  "provider": "mock"
}
```

**Pass:** HTTP 200; `finishReason` is `"tool_use"`; `toolCalls` length ≥ 1; first entry `name` is `"get_weather"`; `arguments` is an object (parsed JSON).

**Fail:** `finishReason` is not `tool_use` or empty `toolCalls`.

---

## 6. Error handling (invalid model)

**Description:** Unknown model returns a structured error JSON body.

```bash
curl -sS -X POST "${BASE}/generate" \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "does-not-exist-xyz",
    "messages": [
      { "role": "user", "content": [{ "type": "text", "text": "hi" }] }
    ]
  }' | jq .
```

**Example response:**

```json
{
  "error": {
    "code": "invalid_request",
    "message": "Unknown model: does-not-exist-xyz"
  }
}
```

**Pass:** HTTP 400; body has `error.code` and `error.message`.

**Fail:** HTTP 200 or missing `error` object.

---

## 7. DeepInfra live (optional)

**Requires:** `FLOW_DEEPINFRA_API_KEY` set to a real key in `.env`. Restart server.

Repeat scenarios **3**, **4**, and **5** with `"model": "deepseek-flash"` in the JSON body.

```bash
curl -sS -X POST "${BASE}/generate" \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "deepseek-flash",
    "messages": [
      { "role": "user", "content": [{ "type": "text", "text": "Reply with exactly: pong" }] }
    ]
  }' | jq .
```

**Pass:** HTTP 200; `provider` is `"deepinfra"`; `model` is `"deepseek-flash"`; text content present; usage tokens > 0.

**Fail:** Auth/network errors, or mock provider used instead of DeepInfra.

**Skip** if `FLOW_DEEPINFRA_API_KEY` is unset.

---

## 8. Anthropic live (optional)

**Requires:** `FLOW_ANTHROPIC_API_KEY` in `.env`, and `LIVE_TEST_MODEL` off. The main
checkout's `.env` often sets `LIVE_TEST_MODEL=deepseek-flash`, which sends every call to
DeepSeek and makes this section's Anthropic checks fail. Turn it off with `LIVE_TEST_MODEL=`
(empty) in this checkout's `.env.local`, or comment the line out of the main `.env`, then
restart the stack.

Anthropic is enabled by a real key, but the registry default is `deepseek-flash`.
General uses Anthropic only when the chat selects a Claude model, or when
`FLOW_DEEPINFRA_API_KEY` is unset and Anthropic is the first enabled provider, in which case
the default is `claude-opus-5-5`.

```bash
pnpm dev
pnpm dev:urls
THREAD=$(./mf thread create --title 'Current Claude probe')
./mf thread send "$THREAD" 'Describe a moonlit mountain in one sentence. Do not use tools.' --json
./mf thread view "$THREAD" --json
./mf log --thread "$THREAD" --source gateway --full --json
pnpm dev --stop
```

**Pass:** text deltas and a completed reply; the durable transcript includes
that reply. Gateway `stream.open` / successful `stream.close` correlation names
`anthropic` and the chat's model (`claude-opus-5-5` when Anthropic is the only key,
`claude-sonnet-5-5` when the chat selects it). Command-union tools (write and work) must
not cause Anthropic's root `oneOf` / `anyOf` schema rejection.

Also exercise valid command selection, not just a text reply:

```bash
pnpm dev
THREAD=$(./mf thread create --title 'Claude command probe' --json | jq -r .threadId)
PROBE="Command projection $(date +%s)"
./mf thread send "$THREAD" "List my works. Create a manuscript document named '$PROBE' containing exactly 'Moonlight silvered the peaks.' Do not change other documents." --json
./mf thread send "$THREAD" "List my works. Copy '$PROBE' to '$PROBE copy'. Do not change the original." --json
./mf doc read "manuscript://$PROBE copy"
./mf thread view "$THREAD" --json
./mf log --thread "$THREAD" --source gateway --full --json
pnpm dev --stop
```

**Pass:** Work `list` and Write `create` / `copy` succeed on their first tool
calls, with no `invalid_arguments` correction loop. Copy includes its required
`from.path`. Read-back matches the original sentence; gateway closes are `ok`.
The projection's command guidance must retain branch purposes, required and
allowed fields; shared field descriptions identify their commands.

**Skip** only if `FLOW_ANTHROPIC_API_KEY` is unset.

---

## 9. OpenAI and Gemini live (optional)

**Requires:** `FLOW_OPENAI_API_KEY` (models `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-5.6-luna`, Responses
adapter) or `FLOW_GEMINI_API_KEY` (`gemini-4-hydrogen`) in `.env`.

Repeat scenarios 3–5 with one of those model ids. For OpenAI, add `"promptCacheRetention": "long"`
to the request body (the smoke server passes the body through, and a request without it reads
short: 30 minutes); a primary-chat request then sends `prompt_cache_options.ttl: "12h"`; check that the second turn reports `cacheReadTokens` and that
a write splits `cacheWriteTokens` / `cacheWriteLongTokens`.

**Skip** if neither key is set.

---

## Self-test runner

Automated quick check (health + one generate):

```bash
pnpm exec tsx tests/smoke/run.ts
```

Expect `smoke self-test passed` on stdout and exit code 0.
