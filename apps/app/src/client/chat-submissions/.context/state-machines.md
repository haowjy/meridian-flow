# Chat submission state machine

One message or write-mode switch from Send to the server's answer. State is
derived from `posted`, `state: "rejected"` and `answer`; don't add a status
field. See [CONTEXT.md](CONTEXT.md).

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

An unresolved submission or rejected switch blocks later sends in that chat so
later messages can't land out of order. An answered switch stays stamped briefly
so other tabs observe the same answer.

The pattern:
[a command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).
