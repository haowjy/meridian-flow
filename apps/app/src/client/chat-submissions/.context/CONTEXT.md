# client/chat-submissions — contracts

- Enumeration keeps account IDs segment-safe. Lock requests are bounded so a
  departed tab can't block takeover.
- The record is written before the first POST. Only a structured refusal is a
  rejection; a transport error, timeout, 5xx, or a success body that fails its
  schema leaves it pending, because the server may have applied the request.
  The driver releases the chat lock and schedules another pass while the pane
  owns delivery. It looks up the same submission id and only posts again if
  the server hasn't seen it. Creation and write-mode switch requests have no
  separate lookup, so the driver replays their idempotent POST.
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

Deferred work: [TODO](TODO).
