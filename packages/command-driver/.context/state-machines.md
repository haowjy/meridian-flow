# Command machine

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [command kinds](../src/types.ts)
- [delivery and settlement](../src/driver.ts)
- [journal contract](../src/memory-journal.ts)

One `CommandRecord` in the account's journal ([`types.ts`](../src/types.ts)). A screen reads three states; the
record has `sent` and `observed` besides.

```mermaid
stateDiagram-v2
  state sending {
    [*] --> waiting: saved, then shown
    waiting --> sent: heads its lanes and is ready; marked sent, then the request leaves
    sent --> sent: no answer, 5xx, 408, 429: same request again after a wait
  }
  [*] --> sending: submit commits to the journal
  sending --> done: 2xx, or the server's stored outcome is done
  sending --> never: readiness failed before send, or stored outcome is never or refused
  never --> sending: retry, new sendId; same place only while nothing later in its lanes was sent
  never --> [*]: dismissed, or after 30 days
  done --> done: observed, once a read of the domain's data that started after it settled returns
  done --> [*]: observed and a minute old
```

- **Saved before it is shown.** `submit` resolves when the append commits; the domain projects
  then. `seq` comes from commit order, so no record is ordered ahead of an earlier commit.
- **One tab delivers.** The tab holding the Web Lock `meridian:commands:<account>` sends every
  record of the account. It lets go on `pagehide` and freeze and asks again on `pageshow` and
  resume. A `wrong_account` or 401 pauses the account and releases the lock until a tab shows
  again.
- **Lanes.** Only the earliest `sending` record of a lane is sent; a record with several lanes
  waits to head all of them. A `done` or `never` record releases its lane, except a `never` of
  a kind with `holdsLane`, which keeps its lanes closed until it is retried (same place) or
  dismissed (the unsent records behind it are dismissed with it: they depended on it). A
  caller may pass lanes as a function of the journal's records, so they are chosen inside the
  transaction that saves the record, not from a snapshot taken before it.
- **An unread journal is not an empty one.** If the first read fails, the driver still asks for the
  lock; the read is tried again when the lock is held, on a nudge, and by any successful write.
- **Ready before the first send.** A kind can wait for a prerequisite in `ready`. A result of
  `false` ends the record `never` without sending. Losing the delivery lock aborts the wait but
  leaves the record for the next delivery owner. A sent record never runs the prerequisite again.
- **A lost answer is resent under the same `sendId`** with backoff (1 s doubling to 30 s); a 500
  is resent slowly (30 s to 5 min) and logged. After a reload a `sent` record is looked up
  (`GET /api/commands/:id`) before it is sent again.
- **Any other 4xx calls `resolve`**, which answers what an earlier attempt did, or stores `never`.
  If `resolve` itself answers 400 (a body the server cannot parse; a 409 is a reused id, which a reload does not fix), the server cannot read what this code sends: the driver
  tells the app (`unreadable`), which treats the tab as stale, and the record keeps its slow
  retry until the reload.
- **The app can hold delivery** (`held`): while a reload is on its way no request leaves and
  records wait in the journal; the reloaded tab sends them. A request already out finishes
  (`delivering` tells the app when none is).
- **Retention is by obligation.** A `done` record stays until a domain read observes it, then a
  minute so other tabs react; a `never` stays until dismissed or retried.
- **Every tab runs `onSettled` once per record it sees settle**, so it must be safe to run twice.
  A tab sees every settled record still in the journal as it opens, so a domain that reads its
  data again per record makes that many requests on each load. A record settled before the tab
  opened is in every read the tab starts, but not in route data the server read first: judge a
  record against when the read began (`refreshWorksSnapshotSince`, `observeWorksReads`).
- **Not sent yet.** `notSent` is true while a record has been unanswered for 10 s, or the
  browser is offline with one waiting. It is the app's only marker of an unsent change.
- Observe a result only after every affected cached read has caught up. A
  stale cached title or override can otherwise reappear when a writer opens it.
- A Work created before its project settles also queues on that project's
  lane; decide inside the journal transaction so creation cannot slip past
  the dependency. Never wait for that journal from the load that mounts it.
- Rename, pin, delete and restore of one chat share its lane and wait on unsettled chat creation. Draft selection also queues behind the Work's draft commands, so a new draft exists before a chat points at it.
- A chat restore waits for confirmed settlement: `keptWith` means the deleted
  Work will restore it later, not that a chat is already present. Rename and
  pin still apply to a deleted chat and show when it returns. Rebuild restored
  Work context after commit; its lock order must not undo a successful restore.
- Press and Undo lane by draft, not Work. An entry settled before tab open
  refreshes only route reads that began before settlement.
- Copy waits for scoped source typing; an unanswered Copy retries by
  preserving its operation ID.

Pattern: [a command that may have landed](../../../.context/state-machines/command-that-may-have-landed.md).
