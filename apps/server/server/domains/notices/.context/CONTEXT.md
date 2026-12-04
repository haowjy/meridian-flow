# Durable notices

A pending notice is not conversation history. Runtime consumes only the
selected rows, in the commit that materializes their notice turn; failed
preparation leaves them pending. Once materialized, keep the bytes stable
across requests for the frozen prefix.

Work-switch notices are one-shot context, not a replacement for the persistent
Work context or proof of write permission. Record a Work rebind's notice in
the same transaction as the switch; collaboration notices are best-effort
after the underlying edit has committed.
