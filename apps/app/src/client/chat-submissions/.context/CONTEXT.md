# client/chat-submissions — contracts

## Start here

- [durable journal](../store.ts)
- [delivery and settlement](../driver.ts)
- [account ownership](../owner.ts)
- [stored composer words](../composer-document.ts)

- Enumeration keeps account IDs segment-safe. Every request made while holding a
  submission lock times out, so a hung request can't block another tab.
- The record is written before the first POST. For writer messages, only
  admission lookup or retirement can confirm rejection of the submission ID.
  An attempt's HTTP error, including a 429 before admission, says nothing about
  an earlier request. The next pass looks up the same ID and posts only on
  `not-seen`. Creation and write-mode switches replay their idempotent POST;
  a switch only releases later messages after a decoded answer for its ID.
- An unanswered attempt releases the lock and shows “Waiting to send.” The
  mounted pane backs off from 2 seconds to 1 minute. Reconnect, focus and
  coming online can wake it early, but never before `Retry-After`. New sends
  and snapshot refreshes do not shorten the wait. A missing chat without
  attested deletion keeps its pane and journal words; the message card offers
  Copy, not Edit or Retry with a new ID.
- Edit waits for the server to retire the rejected submission, writes the words
  to their new owner ahead of newer writing, then retires the local record. A
  crash in between can repeat words but never lose them.
- The optimistic row is keyed by journal record ID, not attempt or submission
  ID. Journal retirement removes that row even if a rebuild between the
  admission acknowledgement and retirement projected it again.
- A reused submission ID with a different payload is an idempotency conflict.
- A local write failure exposes Retry and doesn't authorize Edit or a re-mint.
- Edit stores a tab-local receipt so a reload can't prepend twice.
- A journal record carries its failure occurrence (`requestId`, `attempt`),
  separate from the idempotent submission ID. The driver saves a new occurrence
  before replay or Retry, so a failed local save can't collide with a later
  attempt after reload. Restored failures read the saved occurrence and don't
  allocate one while projecting.
- Storage events that change only occurrence metadata rebuild the view and don't
  wake another replay; another tab starting an attempt isn't evidence that it
  failed. Command additions, removals or state changes can wake it.
- Unsaved switches keep their mode, order and occurrence in the owner until
  retried or withdrawn, because those facts can't survive refused browser storage.
- Pane disposal fences only that pane's recovery session. Account disposal
  invalidates admissions.
