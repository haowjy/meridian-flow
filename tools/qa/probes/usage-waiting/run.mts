import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { applyDevEnvToProcess } from "../../../dev/lib/dev-env.ts";

import { mf, snapshot } from "../stack-cli.mts";

const { threadId } = JSON.parse(mf("seed", "tools/mf/fixtures/chat-timing.json", "--json"));

const { userId } = snapshot(threadId).thread;
const env = { ...process.env };
applyDevEnvToProcess(process.cwd(), env);
if (!env.DATABASE_URL) throw new Error("No database configured for this checkout");
const db = postgres(env.DATABASE_URL, { max: 1 });
let drained = false;

async function grant() {
  await db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('credit_fifo'), hashtext(${userId}))`;
    await tx`
      with lot as (
        insert into credit_lots
          (user_id, source_type, original_amount_millicredits, remaining_millicredits, grant_reason)
        values (${userId}, 'grant', 1000000, 1000000, 'usage_waiting_probe_restore')
        returning id, user_id
      )
      insert into credit_transactions (user_id, transaction_type, amount_millicredits, lot_id)
      select user_id, 'grant', 1000000, id from lot`;
  });
  drained = false;
}

try {
  await db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('credit_fifo'), hashtext(${userId}))`;
    await tx`
      select * from consume_credit_lots_fifo(
        ${userId}::uuid,
        (select coalesce(sum(remaining_millicredits), 0) from credit_lots
          where user_id = ${userId} and (expires_at is null or expires_at > now() or source_type = 'debt'))::bigint,
        ${randomUUID()}::uuid, ${randomUUID()}, '{"probe":"usage-waiting"}'::jsonb
      )`;
  });
  drained = true;
  const body = "Answer after usage returns.";
  const send = spawnSync("./mf", ["thread", "send", threadId, body, "--timeout", "5s", "--json"], {
    encoding: "utf8",
  });
  if (send.error) throw send.error;
  const result = JSON.parse(send.stdout.trim().split("\n").at(-1) ?? "");
  assert.equal(result.reason, "credits_exhausted", send.stderr || send.stdout);
  const before = snapshot(threadId);
  const saved = before.turns.find((turn) => turn.id === result.userTurnId);
  assert.ok(saved, "the blocked writer message should remain in the transcript");
  await grant();
  drained = false;
  mf("thread", "tail", threadId, "--until-idle", "--timeout", "40s", "--json");
  const after = snapshot(threadId);
  assert.ok(
    after.turns.find((turn) => turn.id === saved.id)?.delivery,
    "grant did not wake the saved message",
  );
  console.log("A blocked message stayed saved and settled after a grant, without another send.");
} finally {
  try {
    if (drained) await grant();
  } finally {
    await db.end();
  }
}
