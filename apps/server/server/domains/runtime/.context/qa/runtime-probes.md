# Stage a runtime boundary on the mock stack

## Setup

Use an owned `MODEL_PROVIDER=mock pnpm dev` stack. Wait for `./mf thread view --json` to name the intended pending or streaming turn before taking a racing action; sleep alone does not prove the window.

## Compaction and prefix stability

Set `T` to a fresh mock chat and `E` to an evidence directory. Aim for about 111,000
input tokens on the 128,000-token mock model; the trigger uses the usable window. An argument over about 128 KB fails (`Argument list too long`), so send the
history as several messages:

```bash
BIG=$(python3 -c 'print("A planning sentence. " * 5500)')
for i in 1 2 3 4 5 6; do ./mf thread send "$T" "$BIG" --mock '[{"text":"Short earlier context."}]' --json > /dev/null; done
./mf thread context "$T" --all --view raw --json > "$E/before.json"
./mf thread send "$T" 'Continue the story' --mock '[{"text":"Continue after C."}]' --json > "$E/trigger.ndjson"
./mf thread context "$T" --all --view raw --json > "$E/after.json"
./mf thread send "$T" 'And then?' --mock '[{"text":"Next beat."}]' --json
./mf thread context "$T" --all --view raw --json > "$E/following.json"
```

Expect `thread view --json` to show completed `compaction` rows by the third send, a summary
plus retained tail in the next request, and an identical serialized prefix between the last two
requests in the probe's `following.json`<!-- context-ref: ignore --> output (every message of the earlier request is the start of the later
one). The mock run proves structure; cache-read and spend claims require a separate
real-model run.

## Kill the server mid-summary

Queue a delayed summary and send a message once the summary is pending. Kill only the Nitro child of the stack you started, identified by its scoped server port and PID. Restart the stack without enqueueing compact again. Repair settles the consumed summary once as interrupted; the saved message runs without redelivery of the compact.

## Handoff and fork isolation

Queue a brief with a long delay, hand off at a settled writer turn and send to the destination before the brief finishes. Stop the seed, wait until its claim releases, then Retry with one seed ID twice. The queued message isn't lost; only one retry seed lands. Inspect raw destination requests: the brief, not the source transcript, crosses the boundary.

Capture a fork request, grow and compact the source, then send again on the fork. The serialized inherited prefix is unchanged.

## Observation frontiers across restart

Seed a chapter with a heading and three paragraphs. Read it, restart the stack,
read paragraph 3 in the same and a fresh thread, then fork the original and
repeat the partial read. Dump the rows after each phase:

```bash
./mf doc put manuscript/rp19.md --text $'# Chapter\n\nOne.\n\nTwo.\n\nThree.' --json
./mf thread send "$T" read --mock '[{"toolCalls":[{"name":"read","args":{"path":"manuscript/rp19.md"}}]},{"text":"Read."}]' --json
tools/qa/probes/observation-frontiers.sh "$T"
```

In a draft Work, the room key must be `fork:<draftId>:<documentId>`. Read then write and write then read; the read and the write record once,
and an undo records a frontier in the room it
changed. `recorded_seq` gaps are identity, not an error. The raw model request
contains no frontier fields.

## Re-show reads within the compaction budget

Seed 12 small read documents. Script a summary with `## Documents to keep open` and an ordered list of read JSON objects. Put a document larger than half the headroom before four small reads. The large one is skipped whole, the others keep listed order, and invalid selections must not be retried as whole reads.
