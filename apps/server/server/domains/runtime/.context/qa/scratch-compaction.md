# Scratch before automatic compaction

Run on an owned `MODEL_PROVIDER=mock pnpm dev` stack. Use `./mf` for state and
request inspection, then confirm the transcript in the browser. Mock usage grows
with the request so automatic compaction can be exercised; its synthetic counts
are not provider-performance evidence. Avoid concurrent globally queued scripts.

1. Create a primary mock Agent and a Work chat bound to it. Use a fresh chat for
   each variant. The trigger belongs to the model, not the Agent: about
   111,500 tokens for `mock-llm-v1`. Seed an earlier short exchange, then send
   another short message with a long, tool-free scripted answer. Start with
   about 210 KB of ASCII text (generate the script as a JSON file and use
   `--mock @<file>`; a shell argument that large fails). Putting the bulk of
   the history in the last answer makes it count as new text beyond the prior
   request's usage baseline. Adjust the length or the next message so that
   the next request crosses the trigger but still fits with the invitation.
   A first request alone cannot open the step.
2. Queue the variant with `./mf mock script` **without a match filter**, then
   send the message that crosses the trigger. Give the Scratch responses,
   summary and resumed reply distinct text. Rolling summary requests replace
   the latest user text, so `send --mock` cannot script the whole sequence.
   Use `./mf thread view <id> --json` and
   `./mf thread context <id> --all --view raw --json` to tell the notes
   requests from the summary and resumed reply. Count committed
   `compaction_notes` turns, not copies of the invitation in request prefixes.
3. Zero-call variant: the first response is plain text saying Scratch is
   current. Expect one marker, no tool calls, then the summary and resumed
   reply with no intervening notes request.
4. Batch variant: in one response, call `write` on two new Scratch paths,
   `ls scratch://`, then `write` on a third path. Use small files and finish
   with a tool-free response. Expect all four calls to execute and all three
   files to exist. The listing should see the first two files; the last write
   should show an ordinary write receipt in the browser.
5. Sequential variant: script four short responses with one Scratch call each,
   followed by a tool-free response. Keep the requests within the notes
   allowance and leave enough tree turns for the reply. Expect all four calls
   to run under one invitation. Only after the tool-free response should the
   summary start.
6. Failed and held variant: in one batch, read a missing Scratch file, try a
   manuscript write, list Scratch, then write a small Scratch file. Also try
   `spawn` and `return_result`. Expect an ordinary read error, a successful
   listing and Scratch write, and a persisted neutral `Not run` result
   (`{refusal:"notes_step"}`, `isError:false`) for each out-of-scope call.
   Verify no manuscript change, child or report, and no successful receipt or
   edit stub for a held call in the browser, compacted request or
   `thread_history`. Only `read`, `write`, `ls` and `grep` on Scratch can run.
7. Check the exits and skips separately:
   - **Token limit:** on the first notes response, read a pre-created Scratch
     file large enough to push the next request past the notes limit (start
     with 18,000 ASCII characters for the mock). The read itself runs; the
     next model request is for the summary, even though the response
     contained a tool call. The limit is the smaller of the trigger
     plus 8,192 tokens and the usable window minus the output reserve. Use the
     full request estimate from `loop/compaction/estimate.ts` (no usage
     baseline), not the mock provider's reported tokens. Repeat with a trigger
     crossing where the invitation itself would exceed the limit: expect no
     marker and a direct summary. For a retained Scratch tool group, size the
     compacted request above the trigger but below the usable window; the
     summary and resumed reply should still complete.
   - **Manual and overflow:** run `/compact` in a compactable chat. Separately,
     script a one-shot 400 error (`times: 1`) with message
     `maximum context length exceeded` on a regular reply below the trigger,
     then a summary and resumed reply. Both go straight to
     summary without a notes marker. On overflow, the rejected regular reply
     comes before the summary.
   - **Stop, Retry and recovery:** delay the first notes response and wait
     until the marker is committed. Stop the run and check that no summary
     started. In a fresh run, use a one-shot provider error for the first notes
     response, then Retry. In another run, interrupt this checkout's server
     during the delayed notes response, restart, and wait for recovery to
     settle the interrupted reply before retrying. When compaction triggers
     again, expect the same committed marker and a summary, not a new
     invitation or another notes response. See [RP-5](runtime-probes.md#rp-5-kill-the-server-mid-summary)
     for restarting an owned stack after killing only its server.
   - **Tree budget:** with one shared tree turn left, skip notes and spend it
     on the post-summary reply. With two left, one notes response may run;
     script a small Scratch call in it to check that the next request is
     still the summary. Keep enough token room so the turn budget is what
     ends the step.
8. Read the marker: it requests shared working-state updates only if useful,
   not a handoff file. List Scratch after each run: no automatic `.handoffs`,
   `handoff.md`, chat folders or copied notes.

Cold ordering (requires an event fixture that can emit tools before prose;
the default mock cannot): script a held `return_result` or `spawn` followed by
prose in the same model response. After reload, the paired call must appear once as neutral
Not run before compaction, never as a report or a hidden call. Ordinary failed
`return_result` calls separated from their result by prose retain their reason.
