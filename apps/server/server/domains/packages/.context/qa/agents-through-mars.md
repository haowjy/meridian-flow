# Agents through Mars

The rule: an error, Mars's or Flow's, in one Agent's or skill's file leaves that item out of the
saved version (the rest saves, and the result lists it first); an error in `mars.toml` fails the
Save and the previous version stays; a warning or info saves, with the warning on the result; an Agent never runs with more
access because Flow cannot scope a deny ([contracts](../CONTEXT.md)). Two scripts hold it.

## Database probe

```sh
pnpm test:probes agents-through-mars
```

[`tools/qa/probes/agents-through-mars/run.mts`](../../../../../../../tools/qa/probes/agents-through-mars/run.mts) makes and drops its own `amars_probe_*` database
and runs the real Drizzle store and catalog over it. It checks:

- General is built in. A saved test package provides Fixture Writer and Fixture Reviewer with
  no diagnostics. Fixture Reviewer binds read-only both directly and as Fixture Writer's named target;
- Agent files with Errors are left out (an Error in package findings, unbindable); a missing or
  invalid manifest fails Save; missing references, unscopable tool rules and ignored harness overrides do not prevent the Agent from running;
- files that must resolve with exactly the permission or tool lists their rules give. Ordinary
  tools stay available if unnamed; `"*": deny` creates an allow-list. An explicit `write` or
  `edit` deny keeps an Agent read-only. `ask` runs as allow, a rule on a tool Flow lacks is met,
  and sandbox has no effect on Flow permission;
- one broken Agent left out while the rest of its package saves, a broken manifest keeping the previous version, and fixing a broken Agent by editing the file and saving;
- a chat keeping its revision when the file is edited and saved, and a new chat binding the newest save by name;
- a reader bump: a second reader version's rows, a held old selection reaching the entry's current revision (or refused as unavailable when that revision is), a bound chat's
  child Agents still resolving, and the boot recompile advancing a package left at the old version.

## Server gate

```sh
LIVE_TEST_MODEL= MODEL_PROVIDER=mock pnpm dev
pnpm exec tsx tools/qa/agents-through-mars/server-gate.mts
```

(`LIVE_TEST_MODEL` set in the main checkout's `.env` stops the mock provider booting; the empty
value overrides it.) The gate checks that General is built in, then writes and saves the
same test package in the project. It removes the package from the catalog when done. Run it in a
dev stack you own: the test chats remain.

The gate makes a file with an Error (`effort: 7`), saves it through `POST /api/agents/save`,
and checks that the file is left out (HTTP 200 and an Error) and the Agent is not in the catalog.
It asks Fixture Reviewer to write a manuscript document and checks that the tool refuses and
the document does not exist. It has Fixture Writer spawn Fixture Reviewer twice and checks both
bindings in the database for `permission: read`.

The children's turns use the mock provider's default reply. The gate does not script a child's
own write attempt.
