# Wrap-up before automatic compaction

Run on an owned `MODEL_PROVIDER=mock pnpm dev` stack. Use `./mf` for state and
request inspection, then confirm the transcript in the browser. Mock usage grows
with the request so automatic compaction can be exercised; its synthetic counts
are not provider-performance evidence. Avoid concurrent globally queued scripts.

1. Create a primary mock Agent and a Work chat bound to it. Use a fresh chat for
   each variant. The trigger comes from [`model-catalog.json`](../../../../lib/gateway/model-catalog.json)'s `compaction` policy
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
3. Eager post-reply compaction variant: after the warn hint fires, call a normal
   non-Scratch tool (for example, `write` to `canon` at the Space root) and a
   write to `.meridian/scratch/plan`, then finish with a tool-free reply. Expect both tool calls to execute normally
   (no held results), and expect compaction to run immediately after the reply completes
   while the prompt cache is hot (ending cleanly with no extra reply). Then send a
   follow-up message in a new run: expect it to answer directly in the fresh epoch with
   no second compaction.
4. Mid-run compaction variant: after the warn hint fires, return a tool call whose result
   pushes the next baseline-anchored request estimate past `compactThresholdTokens`.
   Expect the tool call to execute and the next request in the same run to compact
   and continue seamlessly without the stale warn hint in its retained tail.
5. Bypass variants:
   - **Jump past compact ceiling:** cross `compactThresholdTokens` directly on a
     turn (so the marker would exceed `compactThresholdTokens`); expect no marker
     and immediate compaction.
   - **Manual and overflow:** run `/compact` in a compactable chat, and separately
     script a one-shot 400 `maximum context length exceeded` error below the warn
     point. Both compact directly without a warn marker.
   - **Stop, Retry and recovery:** Stop or fail after the warn marker is committed.
     On the next run or Retry, expect the persisted marker to trigger compaction
     directly rather than appending a second marker.
6. Read the marker: it notes the conversation is nearing its context limit and will be
   summarized soon, and invites keeping working normally while saving durable canon or
   world state in the Space and working notes in `.meridian/scratch/`. In a Work chat,
   that path opens the Work Scratch room. Check that the Scratch write does not appear in
   Space files and that the run does not create `.handoffs`, [`handoff.md`](../handoff.md), or chat folders.
