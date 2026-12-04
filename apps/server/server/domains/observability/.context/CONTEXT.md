# Event sinks

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [sink contract](../ports/event-sink.ts)
- [event payload boundary](../safe-event.ts)
- [failure events](../record-failure.ts)
- [correlation](../causal-context.ts)

Pass an explicit sink to each domain; there is no ambient fallback. Detached
work retains its causal scope. A room save starts a new trace and includes
its document joins.

See [diagnostic records and consumption](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/architecture/diagnostics.md).
