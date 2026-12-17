# Chat submission state machine

One message from Send to the server's answer. State is derived from `posted`
and `state: "rejected"`; don't add a status field. See [CONTEXT.md](CONTEXT.md).

```mermaid
stateDiagram-v2
  [*] --> journalled: the record is written to the account's journal
  journalled --> journalled: chat creation unanswered, replay creation
  journalled --> rejected: chat creation refused or unposted derivation failed
  journalled --> posted: posted is saved, then the POST is sent
  posted --> [*]: accepted, the record is retired
  posted --> rejected: admission lookup confirms rejection
  posted --> posted: unanswered, back off then reconcile the same id
  rejected --> journalled: Retry, with a new submission id
  rejected --> [*]: Edit, after the server retires the submission
```

An unresolved submission blocks later sends in that chat so later messages
can't land out of order.

The pattern:
[a command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).
