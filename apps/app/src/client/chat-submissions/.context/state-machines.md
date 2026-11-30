# Chat submission state machine

One message (or write-mode switch) the writer sent, from Send to the server's answer. Send
writes it to a per-account journal in localStorage (`store.ts`), and `driver.ts` posts it from
there. The record has no status field: its state is which of `posted`, `state: "rejected"`
and `answer` are set. The rules are in [CONTEXT.md](CONTEXT.md).

```mermaid
stateDiagram-v2
  [*] --> journalled: the record is written to the account's journal
  journalled --> journalled: chat creation unanswered, replay creation
  journalled --> posted: posted is saved, then the POST is sent
  posted --> [*]: accepted, the record is retired
  posted --> rejected: a structured refusal from the server
  posted --> posted: no usable answer, replay without a click
  rejected --> journalled: Retry, with a new submission id
  rejected --> [*]: Edit, after the server retires the submission
  posted --> answered: a switch is answered, the record is stamped
  answered --> [*]: pruned after the grace period
```

- **`posted` is saved before the first POST.** It means the server may have the message, so
  the record is removed only on the server's word. A record without it can be deleted locally.
- **Only a structured refusal is a rejection.** A transport error, a timeout, a 5xx, or a
  success body that fails its schema all leave the record `posted`, because the server may
  have taken the message. Calling any of those a rejection lets the writer edit and resend
  words the server already has.
- **Replay keeps the id.** An unanswered message looks up the id and only posts again if
  it is unseen. Retry after confirmed message rejection mints a new id and clears `posted`.
- **Unanswered records and rejected switches block later sends in the chat.** A later
  message could otherwise land before the still-unresolved message or switch.
- A write-mode switch is stamped with `answer` instead of being deleted, so every tab reads
  the same server fact. A stamped record is never posted again and is pruned at the first write after
  `ANSWER_GRACE_MS`.

The pattern:
[a command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).
