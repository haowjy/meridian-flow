# Dev contracts

## Start here

- [checkout stack entry](../dev.ts)
- [process lifetime](../dev-supervisor.ts)
- [stack discovery](../lib/dev-stack.ts)
- [checkout ports](../lib/dev-ports.ts)
- [database selection](../lib/dev-db.ts)

## Environment and database

One registry derives worktree databases from the checkout directory and the
main checkout's base URL. Never persist a worktree database name or fall back:
a copied name would silently share writer data. Ports can be configured
because a port clash fails to bind. Keep database credentials out of argv and
the stack record. Do not run the env loader at build time.

Migration installs a missing baseline; a changed hash takes an explicit
reset, except in [opted-in staging deployment](../../../docs/deploy/runbook.md#3-service-variables).
The managed-test bypass must prove an owned disposable database; normal
admin tools use checkout resolution and protect main. Schema reset is not
an infrastructure wipe.

Managed DB tests run on the dedicated RAM-backed (`tmpfs`) `postgres19-test`
container (`54424`) with crash safety disabled so test template clones and drop
checkpoints do not wear the host SSD, leaving dev databases on `postgres19`
(`54423`) crash-safe. A schema-hashed template database is reused across runs;
managed DB workers each receive a clone. Do not raise concurrency with CPU
count or run the check gate and full DB suite together in one worktree.
Detached cleanup avoids putting PostgreSQL's drop checkpoint on a test hook's
deadline. Unmanaged tests have no detached collector; CI clones only its own
runner's local DB. After each test, drain runtime detached work before closing
suite pools.

The DB gate selects by Vitest's dependency graph. Setup, migration and DB
lifecycle changes need the full suite. A missing server must fail the gate
when tests are selected; skipping is only for no related tests. The combined
run rejects a result with no DB test executed.
See [CI commands](../../ci/README.md).

## Stack and readiness

- Read the running record, not the configured ports, when talking to a
  stack. Stopping uses that record even if the edited port setting is wrong.
- Browser URLs use localhost; processes bind loopback. Proxy the incoming
  Host unchanged, including production-client mode: dev sign-in compares
  it to Origin. Hostname allowlists cannot distinguish two local stacks.
- Reload env in the supervisor on each service restart. Loading it into
  the detached parent's environment would leave old values in force.
  Require matching supervisor identity and readiness, not an arbitrary
  process returning on the same ports.
- Stack identity includes PID start time. Capture descendants by parentage
  before signalling, since pnpm starts independent process groups and
  children can be reparented. Check identity again before each signal.
- Tailnet service uses the same port as localhost. A path prefix would be
  stripped. Write the route record *before* publishing. Only remove the
  stack's own single root proxy, never a Funnel. Remove the record only
  after route teardown succeeds, so a stopped or killed supervisor can
  still be cleaned up on the next start. Removing the checkout while
  Tailscale is unreachable can leave a route requiring manual cleanup.

## Stopping and cleanup

A removed checkout stops its supervisor; a killed supervisor can leave
services, so retain their identities in the stack record. Worktree removal
also triggers DB collection; live checkouts, connections, test owners and
manual labels keep their databases.

## Migration and observability helpers

Unexpected bare HTTP on socket paths gets an expected 426. Keep that status
out of error logging for new WebSocket routes. For schema changes see the
[database rules](../../../packages/database/AGENTS.md).
