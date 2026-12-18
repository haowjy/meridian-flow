# Connection status

## Start here

- [connection writes](../domain/connection-service.ts)
- [status checks](../domain/connection-checks.ts)
- [tool selection](../domain/connection-tools.ts)
- [pinned tools](../domain/connection-bake.ts)

Status is a remembered result, not a condition for advertising pinned tools. See [load status](../../../../../../.context/state-machines/load-status.md).

```mermaid
stateDiagram-v2
  [*] --> no_result: added, or the address or token changed
  no_result --> connected: a check or a call is answered
  no_result --> unreachable: a check fails twice or a call cannot connect or times out
  no_result --> needs_sign_in: a 401 or unreadable saved token
  connected --> unreachable: a check fails twice or a call cannot connect or times out
  connected --> needs_sign_in: a 401 or unreadable saved token
  unreachable --> connected: a check or a call is answered
  unreachable --> needs_sign_in: a 401 or unreadable saved token
  needs_sign_in --> connected: a call is answered, or Try again is answered
  needs_sign_in --> unreachable: Try again fails twice or a call cannot connect or times out
```

A result from an old settings version stops counting without clearing it. “Checking…” is never stored.

## Writes

Guard on the current version and start time: a result of an older check cannot replace a newer one, even when it finishes last. Keep completion time distinct from accepted status so it can pace the next check.

## What moves the status ([`domain/connection-checks.ts`](../domain/connection-checks.ts))

Transient check failures get a second try, unlike addresses Flow refused to contact. Background checks skip `needs_sign_in`; a token change or a writer retry can.

## When a check starts

Start due checks off the read and prompt paths, without making either wait. A settings edit or explicit Retry can check immediately; concurrent checks join within one process.

## Tool selection and pin

Selection is the writer’s intent, pin the tested schema. Losing contact clears neither. An address change clears the pin, not the names; a running reply keeps the old pin.

```mermaid
stateDiagram-v2
  [*] --> no_pin: connection added
  no_pin --> pinned: chooser save pins tools
  no_pin --> no_pin: address edit with nothing selected
  no_pin --> pending: address edit with tools selected
  pinned --> pending: address edit clears the pin
  pinned --> no_pin: chooser saves empty selection
  pending --> pinned: successful listing with matching tools
  pending --> no_pin: successful listing has no match or chooser saves empty selection
  pending --> pending: listing fails
  no_pin --> pending: chooser save needs a current listing
  pinned --> pending: chooser save needs a current listing
```

Replace the pin only after a successful listing of the current version and selection. The first successful recovery settles even if no tools match. Save the writer’s selection if the listing fails or settings change; don’t save a pin for stale settings.

## Webhook delivery

One MCP Events webhook subscription's delivery schedule, a [job worked under a lease](../../../../../../.context/state-machines/job-under-a-lease.md) ([`adapters/drizzle/event-subscription-store.ts`](../adapters/drizzle/event-subscription-store.ts), [`lib/mcp-server/events/webhooks.ts`](../../../lib/mcp-server/events/webhooks.ts)).

```mermaid
stateDiagram-v2
  [*] --> due: subscribed (next_attempt_at = now)
  idle --> due: a ring, a refresh or the sweep finds an item past the watermark
  due --> held: one process claims it (claim_token, claimed_until in database time)
  held --> idle: every waiting item sent, or given up on, and nothing left
  held --> due: items left over past this claim's ten
  held --> retrying: a POST failed (failed_attempts + 1)
  retrying --> due: next_attempt_at passes (30 s, 2, 4, 8 min)
  held --> due: the lease expires (the process died)
  held --> [*]: access lost: subscription deleted
  idle --> [*]: expired: purged by the sweep
```

Triggers only move `idle` to `due`; they never touch `retrying`, so a burst of rings can't spend a
retry early. Only the claim holder sends, and every write it makes names its token while the lease
holds. The fifth failure on one item gives up on that item (410 and 413 at once): the watermark
passes it and the message still reaches the chat on its next tool call.
