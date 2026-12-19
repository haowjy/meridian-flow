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

One MCP Events webhook subscription's delivery, a [job worked under a lease](../../../../../../.context/state-machines/job-under-a-lease.md) whose lease is the claimed attempt ([`adapters/drizzle/event-subscription-store.ts`](../adapters/drizzle/event-subscription-store.ts), [`lib/mcp-server/events/webhooks.ts`](../../../lib/mcp-server/events/webhooks.ts)).

```mermaid
stateDiagram-v2
  [*] --> due: subscribed (next_attempt_at = now)
  idle --> due: a ring, a refresh or the sweep, with a message past the watermark
  due --> idle: a claim finds nothing waiting
  due --> attempting: a claim takes the head message (attempts + 1, new claim_token, next_attempt_at = now + window)
  attempting --> due: 2xx, 410, 413 or the fifth failure settles it, and more waits
  attempting --> idle: settled, and nothing waits
  attempting --> due: the window passes (the POST failed, or its worker died)
  attempting --> due: a trigger, once the client took the message
  due --> due: a claim finds the head's fifth attempt unrecorded and gives it up
  attempting --> [*]: access lost: deleted under the claim
  idle --> [*]: expired: purged by the sweep
```

The window (30 s, 2, 4, 8 min; 30 s for the fifth) is both the retry delay and how long the claim
holds the row: no second clock. The claim reads the head under the row's lock, so a stale reader
can't claim a message the client already took or restart another message's count. Only a claim
sends, after checking its token still holds and its window hasn't passed; every write after it
names the token, which no later claim, re-subscription or refresh reproduces. Triggers never touch
a row retrying a message that still waits, so a burst of rings can't spend an attempt early.
Messages given up on still reach the chat on its next tool call.
