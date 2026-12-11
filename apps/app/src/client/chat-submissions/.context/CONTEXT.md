# client/chat-submissions — contracts

- Account key prefixes end with `:` so one account ID can't prefix-match another
  during enumeration. Every request made while holding a submission lock times
  out, so a hung request can't block another tab.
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
- `ComposerSessionDraft` keeps two separate slots under one monotonic revision
  floor: the normal unsent draft (`current`) and the active edit (`editSession`).
  Typing, sending, cancelling, or recovering an edit never overwrites or merges
  into the normal draft; only closing a modified edit without Cancel or Send
  prepends its words atop `current`.
- Edit waits for the server to retire the rejected submission, writes the words
  to their new owner, then retires the local record: a plain message prepends
  ahead of newer writing in `current`, while a rejected message edit calls
  `recoverEdit` to load into `editSession` when its target is still on the
  active branch (or prepends to `current` and closes `editSession` if the target
  left). A crash in between can repeat words but never lose them.
- Key the optimistic row by journal record ID, since attempt and submission IDs
  change; journal retirement removes that row even if an intervening rebuild
  re-projected it.
- A reused submission ID with a different payload is an idempotency conflict.
- A local write failure exposes Retry and doesn't authorize Edit or a re-mint.
- Edit stores a tab-local receipt so a reload can't prepend twice.
- Save a new failure occurrence (`requestId`, `attempt`) before replay or Retry
  so a failed local save can't collide after reload; projection reads the saved
  occurrence and never allocates one.
- Storage events that change only occurrence metadata rebuild the view and don't
  wake another replay; another tab starting an attempt isn't evidence that it
  failed. Command additions, removals or state changes can wake it.
- Unsaved switches keep their mode, order and occurrence in the owner until
  retried or withdrawn, because those facts can't survive refused browser storage.
- Pane disposal fences only that pane's recovery session. Account disposal
  invalidates admissions.
