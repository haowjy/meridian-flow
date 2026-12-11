# DB fixture choices

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

Follow the [isolation rules](../AGENTS.md). Use the committed thread fixture
for real runs, session locks or separate processes; rollback isolation cannot
cover their connections.

Use [agentFixture](../agent-fixture.ts) instead of assuming what the shipped
writing pack contains; don't make its two Agents' skills identical or let the
reviewer edit, because tests rely on the difference.

Keep one draft-tree world per case. Use the composed command verbs and assert
on their visible outcomes; seed only states the product cannot reach. In a
lock-interleave order table, name outcomes after the runs, not whichever
arrived first.
