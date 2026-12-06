# Remote MCP contracts

## Start here

- [connection writes](../domain/connection-service.ts)
- [status checks](../domain/connection-checks.ts)
- [tool selection](../domain/connection-tools.ts)
- [pinned tools](../domain/connection-bake.ts)

The shared MCP client owns the protocol. Flow owns connection names, settings
and pins; use `resolveByName` for both settings and prompt resolution so a
project name shadows the same account name consistently.

## Connection changes

Pins are immutable because saved bakes and tool updates name their IDs. A new
address clears the pin but preserves the writer's selection. A failed health
check does not hide a pin; starting a chat never waits for a check. See the
[connection states](state-machines.md#tool-selection-and-pin).

Key sessions by account, connection and settings version. Changing a token
or address changes the version so another process cannot reuse its session.
Ciphertext is bound to the connection and account; never send tokens to the
browser or logs. Losing the encryption key requires writers to reenter tokens.

Use the shared public-address fetch seam. Rewording a refusal in
[`lib/mcp-client.ts`](../../../lib/mcp-client.ts) can break the matcher in [`domain/connection-checks.ts`](../domain/connection-checks.ts)
until the runtime client exposes a typed refusal. Keep outbound HTTP/1.1:
an aborted HTTP/2 request can leave an orphan stream whose idle close throws.

## The tools and the bake

A chat's connection list is prompt text, not dynamic tool definitions.
Tool updates change held pins without rewriting the baked catalogue. Calls
use only the run's held pins; children inherit the parent's held set, not its
account's connections. Primary chats re-resolve names and pins at run start,
independent of connection health.

Write a committed call record before dispatch, even in a script. Do not call
from an open transaction. After the server answers, a local storage, record
or status failure must not hide the outcome from the model or turn it into a
retry. The restart stub shares the failed-script call rendering: an unfinished
record may have run, and is never sent again. Call records outlive connection
removal, and replies belong to the chat's storage prefix.

Deferred built-ins use the ordinary built-in handler; don't create connection
records for them. Scripts only dispatch remote tools and use the same receipt
seam as individual calls. Preserve source line numbers when stripping fences
and types.

Scripts also get `functions.<connection>.<tool>(args)`, the shape OpenAI models
guess, from a one-line Proxy prelude in `script-code.ts`. It sits on the
script's first line so line numbers stay the model's; only line 1's column is
shifted back. Every form routes through `call`, so a wrong name gets the same
refusal listing the held tools and one `tool.wrong_call` event (toolName
`mcp_run`, `attemptedCall`, no argument values). Keep the runtime package
generic: this shape is Flow's. Document editing stays on the top-level tools,
never in scripts: prose inside nested JS strings costs escaping and quality.

The QuickJS worker and WASM assets must be present at boot; Nitro
traces the runtime package and `pnpm smoke:prod-boot` checks this dependency.

`McpDescribeAfterCompaction` compares the current and initial bake IDs, so it
counts Agent swaps too; join on response ID to measure its model-time cost.
