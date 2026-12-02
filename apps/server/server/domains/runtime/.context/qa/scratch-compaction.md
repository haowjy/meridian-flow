# Wrap-up before automatic compaction

Run on an owned `MODEL_PROVIDER=mock pnpm dev` stack. Use `./mf` for state and
request inspection, then confirm the transcript in the browser. Mock usage grows
with the request so automatic compaction can be exercised; its synthetic counts
are not provider-performance evidence. Avoid concurrent globally queued scripts.

1. Create a primary mock Agent and a Work chat bound to it. Use a fresh chat for
   each variant. The trigger comes from `model-catalog.json`'s `compaction` policy
   and the model's window/output reserve (`resolveCompactionTrigger`). Seed an
   earlier short exchange, then send another short message with a long, tool-free
   scripted answer (generate the script as a JSON file and use `--mock @<file>`)
   so that the next request crosses `warnThresholdTokens` while staying under
   `compactThresholdTokens` with the wrap-up marker. A first request alone cannot
   open wrap-up.
2. Queue the variant with `./mf mock script` **without a match filter**, then
   send the message that crosses the warn point. Give the wrap-up responses,
   summary and resumed reply distinct text. Use `./mf thread view <id> --json`
   and `./mf thread context <id> --all --view raw --json` to inspect committed
   `compaction_notes` turns and summary requests.
3. Finish-turn wrap-up variant: during wrap-up, call a normal non-Scratch tool
   (such as `write` on `kb/` or `manuscript/`) and a `.meridian/scratch/` write, then
   finish with a tool-free reply. Expect both tool calls to execute normally (no
   held results), and expect the run to end cleanly on the tool-free reply
   without compacting inline. Then send a follow-up message in a new run: expect
   compaction to run first before generating the reply.
4. Mid-run compaction variant: during wrap-up, return a tool call whose result
   pushes the next baseline-anchored request estimate past `compactThresholdTokens`.
   Expect the tool call to execute and the next request in the same run to compact
   and continue seamlessly.
5. Bypass variants:
   - **Jump past compact ceiling:** cross `compactThresholdTokens` directly on a
     turn (so the marker would exceed `compactThresholdTokens`); expect no marker
     and immediate compaction.
   - **Manual and overflow:** run `/compact` in a compactable chat, and separately
     script a one-shot 400 `maximum context length exceeded` error below the warn
     point. Both compact directly without a wrap-up marker.
   - **Stop, Retry and recovery:** Stop or fail during wrap-up after the marker is
     committed. On the next run or Retry, expect the persisted marker to trigger
     compaction directly rather than appending a second marker.
6. Read the marker: it invites finishing the current step and saving durable canon
   or world state to `kb/` or working notes to `.meridian/scratch/`, and states that no
   handoff file is needed. List Scratch after each run: no automatic `.handoffs`,
   `handoff.md`, or chat folders.
