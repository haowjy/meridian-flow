# Chat submission state machine

## Start here

- [durable journal](../store.ts)
- [delivery and settlement](../driver.ts)
- [account ownership](../owner.ts)
- [stored composer words](../composer-document.ts)

One message (or write-mode switch) the writer sent, from Send to the server's answer. Send
writes it to a per-account journal in localStorage ([`store.ts`](../store.ts)), and [`driver.ts`](../driver.ts) posts it from
there. The record has no status field: its state is which of `posted`, `state: "rejected"`
and `answer` are set. The rules are in [CONTEXT.md](CONTEXT.md).

```mermaid
stateDiagram-v2
  [*] --> journalled: the record is written to the account's journal
  journalled --> journalled: chat creation unanswered, replay creation
  journalled --> posted: posted is saved, then the POST is sent
  posted --> [*]: accepted, the record is retired
  posted --> rejected: admission lookup confirms rejection or a switch is refused
  posted --> posted: unanswered, back off then reconcile the same id
  rejected --> journalled: Retry, with a new submission id
  rejected --> [*]: Edit, after the server retires the submission
  posted --> answered: a switch is answered, the record is stamped
  answered --> [*]: pruned after the grace period
```

An unresolved submission or rejected switch blocks later sends in that chat;
otherwise a later message could land out of order. An answered switch stays
stamped briefly so other tabs observe the same answer. An unanswered message
keeps its ID and needs a lookup before replay; confirmed rejection permits a
new submission ID. See [the admission contracts](CONTEXT.md).

The pattern:
[a command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).
