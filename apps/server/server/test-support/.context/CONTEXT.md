# DB fixture choices

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [file isolation](../db-test-file-setup.ts)
- [table reset](../drizzle-reset.ts)
- [runtime fixtures](../composed-runtime.ts)
- [Agent fixtures](../agent-fixture.ts)

Follow the [isolation rules](../AGENTS.md). Use the committed thread fixture
for real runs, session locks or separate processes; rollback isolation cannot
cover their connections.

Use [agentFixture](../agent-fixture.ts) instead of assuming what the shipped
writing pack contains. The two Agents deliberately share one skill and not
another; the reviewer's read-only policy applies both directly and as a child.

Keep one draft-tree world per case. Use the composed command verbs and assert
on their visible outcomes; seed only states the product cannot reach. In a
lock-interleave order table, name outcomes after the runs, not whichever
arrived first.
