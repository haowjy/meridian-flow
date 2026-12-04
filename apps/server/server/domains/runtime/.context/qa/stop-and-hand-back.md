# Stop and hand-back probes

These live checks cover Stop decisions that depend on the adapter's lease and
receipt state. Run each with a fresh thread and confirm the browser last.

## Setup

Follow [Runtime probes](runtime-probes.md#setup): use a disposable
worktree, `MODEL_PROVIDER=mock pnpm dev`, `pnpm dev:urls`, and explicit
`MF_SERVER_URL` and `MF_APP_URL` as the browser URL. Set `E` to a directory under the work item's
the evidence directory.

```bash
seen() { ./mf api GET "/api/threads/$T/snapshot" | jq -c '.liveState.runState | {seenThrough:.sentThrough, seenExecutionId:(.execution.executionId // null)}'; }
stop() { ./mf api POST "/api/threads/$T/stop" --json --data "{\"requestId\":\"$(node -p 'crypto.randomUUID()')\",\"seenThrough\":$1,\"seenExecutionId\":${2:-null},\"mine\":${3:-[]}}"; }
```

Hold a reply open with a delayed mock, queue messages behind it, and read the
inbox and turns with [`tools/dev/psql`](../../../../../../../tools/dev/psql). A handed-back row has
`delivered_at` set, no `delivered_by_turn_id`, and `handed_back_by` set. A row
answered by a run has `delivered_by_turn_id` set.

```bash
./mf thread send "$T" first --mock '[{"text":"A long reply.","delayMs":20000}]' --json > "$E/first.ndjson" & FIRST=$!
for i in $(seq 20); do sleep 1; seen | grep -q '"seenExecutionId":"' && break; done
```

Use these readbacks after every decision:

```sql
SELECT seq, provenance->>'kind' AS prov, delivered_at IS NOT NULL AS delivered,
  delivered_by_turn_id, handed_back_by
FROM thread_inbox_messages WHERE thread_id = '<T>' ORDER BY seq;
SELECT id, role, status, execution_id FROM turns
WHERE thread_id = '<T>' ORDER BY created_at;
```

Read the database through this worktree's [`tools/dev/psql`](../../../../../../../tools/dev/psql); do not infer the
decision from a background `send` exit code. Join every background send with
`wait`. In the browser, repeat the same action with the Stop button and compare
the composer and rows with `./mf thread view --json`.

- Save the view watermark, then dispatch M2 and Stop with the old view. M2 must not be handed back or cancelled; repeat from a second tab that hasn't seen M2.
- Delay reservation until there is a lease without a carried turn. Queue M2 and Stop with no execution ID: M2 comes back, but `cancelledExecutionId` is null.
- Fail a reply, hold its explicit Retry with a delayed mock, and Stop the Retry's execution. No writer words return and the previous failure does not reappear.
- Let an execution adopt M1 and a later M3 at a tool boundary. Stop using only M1's watermark and that execution ID. The later message fences cancellation; check `answered`, `handedBack` and `handed_back_by` rather than treating a cancelled-looking spinner as proof.
