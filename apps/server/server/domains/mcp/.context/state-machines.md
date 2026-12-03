# Connection status

What Flow last learned about whether a connection works. It is stored on the connection row, so
settings and every server process read the same one. Chat bakes do not filter on status. Design:
[connection status](https://github.com/haowjy/meridian-flow-docs/blob/main/work/shared-mcp-design/design/CONNECTION-STATUS.md).
It follows the [load status](../../../../../../.context/state-machines/load-status.md) rule that a
result counts only if it is still the one being waited for, with two kinds of failure.

```mermaid
stateDiagram-v2
  [*] --> no_result: added, or the address or token changed
  no_result --> connected: a check or a call is answered
  no_result --> unreachable: a check fails twice or a call cannot connect or times out
  no_result --> needs_sign_in: a 401
  connected --> unreachable: a check fails twice or a call cannot connect or times out
  connected --> needs_sign_in: a 401 to a check or a call
  unreachable --> connected: a check or a call is answered
  unreachable --> needs_sign_in: a 401 to a check or a call
  needs_sign_in --> connected: a call is answered, or Try again is answered
  needs_sign_in --> unreachable: Try again fails twice or a call cannot connect or times out
```

`status` is null or one of three values, and `status_version` is the `settings_version` it was
learned under. **No result** is `status` null *or* `status_version` ≠ `settings_version`: an edit
makes a new version and the old status stops counting without being cleared. "Checking…" is never
stored.

## Writes

`ConnectionStore.writeStatus` is one guarded `UPDATE`: it applies only when the check or call ran
under the **current** settings version and **started after** the status already stored (or the
stored status is of an older version). Two races follow from that and are proven on the running
system:

- A check that returns after the writer changed the token: its version is stale, the write is
  refused, the new version's own check decides.
- A check that races a call (or two processes at once): the one that **started later** wins,
  whichever returns first.

`check_finished_at` is separate: it records that a check of the current version ended, kept or not,
and paces the next one. A connection with a pin remains in prompt bakes regardless of its current status.

## What moves the status (`domain/connection-checks.ts`)

| Event | Result |
|---|---|
| Check answered; a call `answered`, `rejected` or `too_large` | `connected` |
| `unauthorized` from a check or a call | `needs_sign_in` |
| A check fails, and a second one 3 s later (`start_failed`, `connect_timeout`, `disconnected`, `server_error`, `bad_reply`, `forbidden`, a timeout) | `unreachable`, with the reason |
| A check Flow refused to make (a private address) or a redirect it will not follow | `unreachable` at once, with no second try, and a reason of its own for a redirect |
| A check is `rate_limited` | unchanged |
| A call `start_failed`, `connect_timeout`, `disconnected` or `call_timeout` | `unreachable`, with the reason |
| Any other call failure | unchanged |

`needs_sign_in` waits for the writer: background checks
skip it, a new token starts from no result, **Try again** (`POST …/check`) runs one now.

## When a check starts

`startDue` runs a check in the background when there is no result, or the last one finished more
than a minute ago (`CHECK_INTERVAL_MS`), and the connection is not `needs_sign_in`. Callers: the
list route (app open, return after being away, new chat, settings open, and once a minute while
a screen shows an unreachable connection: the app asks again), and a committed bake or tool update that adds a connection. Adding or editing a connection and Try again
check at once. Within one process a second request joins the check already running. A status that
changes publishes `mcp-connections-hint` to the account's open projects (`publishToUser`), and the
app asks again.

## Tool selection and pin

The selected names record what the writer wants. The pin records the tool definitions that
chats can use. Losing contact does not clear either; editing the address clears the pin, not
the names. Each run reads the pin; a new selection or address can change the next run’s
held surface, but never the pin bytes a running reply already holds.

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

The connection stores `pin_pending` when it needs a listing for the current selection.
A reachable check or an explicit tool listing pins the available subset on the first
successful listing and clears that flag, even if no tools match. The app does not poll
a connected row. The recovery write checks the settings version, selection, and pending
flag under the same lock, so a later edit or save wins. A chooser save writes the selected
names even if settings changed or the listing failed; it only replaces the pin if the
settings version still matches and the listing succeeded (an empty selection needs no
listing).
