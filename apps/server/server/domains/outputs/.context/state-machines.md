# Roleplay turn

## Start here

- [roleplay turn](../interactive/roleplay-runner.ts)
- [play session](../interactive/play-sessions.ts)
- [tools bound to the release](../interactive/snapshot-tools.ts)

One request attempts one exchange; there is no durable job. The single-replica gate prevents two turns from reading and spending on the same saved history.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Running: signed-in player submits a turn
    Running --> Running: call model, read frozen canon, settle usage
    Running --> Idle: fit and save the latest exchange
    Running --> Idle: failure leaves prior state unchanged
```

Do not hold a DB transaction over generation. A call can bill even if the exchange does not land. Check the size before spending; after a lost response, read the Play Session before re-sending.
