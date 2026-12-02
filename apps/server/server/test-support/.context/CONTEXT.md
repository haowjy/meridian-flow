# test-support — depth

Rules to know first: [AGENTS.md](../AGENTS.md).

## Thread fixtures

Use `useRollbackTestDatabase` for repository and assembly tests that need one
connection. Use `useCommittedThreadDatabase` for tests that start a real run,
hold a session advisory lock, or spawn a separate process. It resets through
the user rows before each case; its after-all hook drains detached work before
closing the pool.

## Agent package fixture

Use [agentFixture](../agent-fixture.ts) rather than relying on which writing Agents ship with Flow.
The writer names a read-only reviewer as a subagent. The reviewer uses `mode: primary` so tests can
check the same permission in a direct chat and in a spawned child. Both Agents grant
`fixture-review`, which has a resource. Only the writer grants `fixture-draft`, so the tool tests
can check that the reviewer's chat cannot read a skill it hasn't bound.

## Detached work

The server DB setup drains detached work after each case, once file-local
teardown finishes and before suite pool closers run. A file-level drain remains
the backstop before the next file uses that worker. A file `afterAll` that starts
detached DB work must use `closeTestDatabase`.

The reset helper cannot drain an isolated tracker, so harnesses share
`processDetachedWork`. A document room's debounced save runs without being awaited,
so it joins the same tracker. Collab producers stop and join their
own work through `collab.lifecycle.dispose`, which a harness awaits before
resetting rows, so running work cannot deadlock against the reset's locks. See
[collab's CONTEXT.md](../../domains/collab/.context/CONTEXT.md).

## Draft-tree suites

One world per case. `draft-tree-seeds.ts` writes rows the way the product leaves
them; `draft-tree-commands.ts` drives the composed runtime and has no Apply verb.
Assert through these verbs (what the writer or a reader sees), not raw tables, and
seed only states the product can't reach yet. Lock races go through
`lock-interleave.ts`: `race` names each run, so an order table reads the same
outcome whichever ran first, and `waitForPostgresLock` gives bespoke lock
observations one deadline.
