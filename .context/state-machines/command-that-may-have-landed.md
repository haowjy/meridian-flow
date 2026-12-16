# A command that may have landed

## Start here

- [command retries](../../packages/command-driver/src/driver.ts)
- [chat submission retries](../../apps/app/src/client/chat-submissions/driver.ts)
- [durable command outcomes](../../apps/server/server/shared/commands/drizzle-commands.ts)

The writer does something, the app shows it at once, and the request that tells the server can
end three ways: accepted, refused, or unanswered. The third is the one that shapes the machine.
A timeout, a dropped connection, a 5xx or an unreadable body says nothing about whether the
server acted.

```mermaid
stateDiagram-v2
  [*] --> local: the writer acts, and sees the result
  local --> sent: identity saved, then the request goes out
  sent --> confirmed: the server accepts
  sent --> refused: the server answers no, in a form it defines
  sent --> uncertain: no usable answer
  uncertain --> sent: replay with the same identity, or look the identity up
  refused --> local: the writer retries, as a new command
  confirmed --> [*]
  refused --> [*]: dismissed
```

The rules, and why:

- **The command's id is made on the client and saved before the first send.** A replay then
  carries the same id, and the server recognises it and does not act twice. A command that is sent before it is saved
  can be lost by a reload while the server keeps its effect.
- **Only a structured refusal counts as refused.** Anything else is `uncertain`. Calling an
  unanswered request a failure lets the writer redo something the server already did: a
  duplicate message, a second project, a change applied twice.
- **`uncertain` is resolved by asking again**, by replaying the same request or by looking the
  identity up, never by guessing. Until it resolves, the command stays and whatever is queued
  behind it waits.
- **A retry of an unanswered command keeps its id**, so the server does not act twice.
- **The server stores the answer** so a replay gets the same one.

## Where the instances differ

No instance follows every rule. Before copying one, check what it does:

| Instance | Survives a reload | Retries by itself | Retry after a refusal |
|---|---|---|---|
| Command driver (Work, draft, press, Copy, project create and rename, chat overrides, rename, pin, delete and restore) | Yes, in the account's IndexedDB journal | Yes, backoff, from the one tab holding the lock | Same record, new send id |
| Chat submission | Yes, in the account's localStorage journal | Yes, its submission driver replays | New submission id |
| Fork and handoff | Yes, same tab (`sessionStorage`) | Re-posts after a reload only | Same id; a refusal and no answer are both `failed` |
| Agent package import | No, memory only | No | Same reviewed source and operation ID |
| Import creation | No, memory only | No | Same import id |
| Queued control | No, memory only | No | Same id; a refusal and no answer are both `failed` |
| Hand-back and Stop | Yes, in the host's command store | No; Retry or resume | None: a refusal drops the command |
| Package Save word | No, memory only | No; Retry | None: a failed check is a result, not a refusal |
| Package Revert and Undo | No, memory only | No; Retry reuses the id | Conflicts are not reissued under a new id |

Before copying an instance, check how it treats uncertainty. Fork and handoff
and queued control can show failure without a definite refusal. In-memory
commands cannot recover after reload. A composer Work move rereads the
binding when the request ends rather than replaying an unanswered move.

## Instances

| Machine | Where | What it calls the unanswered state |
|---|---|---|
| [Command driver](../../packages/command-driver/.context/state-machines.md) | package | `sending`, delivered until the server's stored outcome is known |
| [Chat submission](../../apps/app/src/client/chat-submissions/.context/state-machines.md) | App | `posted`, with no answer |
| [Agent package import](../../apps/app/src/features/agents/.context/state-machines.md#agent-import) | App | Retry on the pending package; an operation ID replays its receipt |
| [Import creation](../../apps/app/src/features/import/.context/state-machines.md) | App | `uncertain` |
| [Queued control](../../apps/app/src/features/chat/.context/state-machines.md) | App | `failed`, retried under the same id |
| [Hand-back and Stop](../../packages/thread-client/.context/state-machines.md) | thread-client | `ambiguous` |
| [Package Save word](../../apps/app/src/features/agents/.context/state-machines.md) | App | `unreached`; a resent Save or Undo is matched by content or `saveId`, not an id |
| [Package Revert and Undo](../../apps/app/src/features/agents/.context/CONTEXT.md#save-and-upstream) | App | the request's Retry notice; the server stores one outcome per id |
| [User-turn admission](../../apps/server/server/domains/runtime/.context/state-machines.md) | Server | no record until the server commits a decision |
| Command (every kind) | Server | no machine: one `commands` row, written first in the effect transaction with its final outcome; `POST /api/commands/:id/resolve` settles an id the sender cannot account for |
