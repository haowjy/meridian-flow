# Saved messages waiting for usage

Use an owned worktree with `MODEL_PROVIDER=mock pnpm dev`. Discover its HTTPS
URLs with `pnpm dev:urls`. Use `./mf project list --json` to find the dev
account and project, then `./mf thread create` and one successful send to make
an existing chat. Query this checkout's database with [`tools/dev/psql`](../../../../../../../tools/dev/psql);
never use another checkout's database.

## Exhaust usage without removing ledger history

With noninteractive `psql`, pass the account UUID as `-v user_id=<uuid>`:

```sql
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('credit_fifo'), hashtext(:'user_id'));
SELECT * FROM consume_credit_lots_fifo(
  :'user_id'::uuid,
  (SELECT COALESCE(SUM(remaining_millicredits), 0) FROM credit_lots
   WHERE user_id = :'user_id'::uuid
     AND (expires_at IS NULL OR expires_at > NOW() OR source_type = 'debt'))::bigint,
  gen_random_uuid(), gen_random_uuid()::text, '{"probe":773}'::jsonb);
COMMIT;
```

Do not remove the free-tier entitlement grant: that would make the billing
policy grant it again instead of testing exhausted usage. Use a fresh debit
idempotency key on each drain, as above; replaying a key does not drain again.

In an existing chat and in New chat, send and reload. Expect the message and the blocked card to persist, and `liveState.runState.blocked.reason` to be `credits_exhausted`. A CLI send must report blocked rather than time out.

## Restore usage and observe without another send or reload

Append a grant and its matching ledger transaction in one transaction:

```sql
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('credit_fifo'), hashtext(:'user_id'));
WITH lot AS (
  INSERT INTO credit_lots
    (user_id, source_type, original_amount_millicredits,
     remaining_millicredits, grant_reason, metadata)
  VALUES (:'user_id'::uuid, 'grant', 1000000, 1000000,
          'usage_waiting_probe_restore', '{"probe":773}')
  RETURNING id, user_id
)
INSERT INTO credit_transactions
  (user_id, transaction_type, amount_millicredits, lot_id, metadata)
SELECT user_id, 'grant', 1000000, id, '{"probe":773}' FROM lot;
COMMIT;
```

Replies must start without another send or reload. Separately hold the admitted send's POST response until its message blocks, grant credits and await the reply, then release the response. The CLI returns the completed turn, not an old blocked event.

With no pending writer message, enqueue then withdraw the only blocked compact control. Check `threads.inbox_blocked_reason` clears even if notices remain.
