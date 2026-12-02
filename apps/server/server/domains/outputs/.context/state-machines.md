# Roleplay turn

Each request makes one attempt to append a user message and model reply. It
does not create a durable job. Flow runs one server replica, so the session's
in-process gate prevents two turns from reading the same history and both
spending credits before either commits.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Running: signed-in player submits a turn
    Running --> Running: call model, read frozen canon, settle usage
    Running --> Idle: persist both messages and state delta
    Running --> Idle: failure leaves prior state unchanged
```

The gate releases whether the model finishes or fails. There is no open DB
transaction during generation. A second turn gets 409 while the first runs.
Calls already dispatched can charge credits even if the turn doesn't land,
for example if the model hits its tool limit or returns an oversized state.
If the response is lost, GET the Play Session before submitting again.
