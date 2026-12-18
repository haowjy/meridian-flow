# CI checks

[CI](../../.github/workflows/ci.yml) runs as the release gate when
[Deploy](../../.github/workflows/deploy.yml) calls it via
`workflow_call` (whenever at least one service needs deploying), and on manual
`workflow_dispatch`. Its five parallel quality jobs are:

- `quality-static`: Biome lint (`lint:biome`, including `noConsole` debug-probe rules), app `/` entry import boundaries (`check:app-entry`), server domain imports (`check:domains`: no cycle between domains, no value-imports of `server/lib/`, and cross-domain imports through `index.ts`), the atlas (`check:atlas`: map links, coverage and imports), guide references (`check:context`), formal spec fingerprints and Quint models (`check:specs`: checks code-symbol fingerprints in `*.spec.json` against the source and runs Quint models plus deliberately broken mutant specs to prove invariants catch regressions; runs all models when `CI=true`), and migration history, destructive-DDL lint, schema, and Drizzle snapshot validation (`check:migrations`).
- `quality-typecheck`: parallel incremental `tsc --noEmit` across all workspace projects, with runner-local `.tsbuildinfo` caching only.
- `quality-test-1` and `quality-test-2`: the default unit test projects, using
  Vitest `--shard=1/2` and `--shard=2/2` on the same `test` script with
  `TREE_SEEDS=0` (which excludes `packages/project-tree/src/property.test.ts` so
  the shards balance).
- `quality-tree-property`: runs `packages/project-tree/src/property.test.ts`
  at `TREE_SEEDS=300` in its own job.

Each job installs Node (pinned in the workflow) and pnpm. Jobs that need Git
history (`quality-static`, `quality-test-1`, `quality-test-2`) use
`fetch-depth: 0` with `filter: blob:none` so history queries stay fast without
downloading historical blobs.

Lint and the small checks share a runner because together they take seconds,
not minutes. The `quality` aggregate depends on all five jobs, runs
under `always()`, and fails unless every dependency succeeded. The jobs are explicit rather
than matrix children so the aggregate checks each result directly, including
after partial reruns. A failing group does not cancel the others.

`tools/ci/checks.mjs` is the single check list shared by local `pnpm check`
(`tools/ci/run-check.mjs`) and the CI partitions (`tools/ci/run-check-group.mjs`).
`run-check.mjs` runs every check concurrently with buffered output, prints
per-check timings and any failure logs, and appends each failed check as a JSONL
line to `${XDG_STATE_HOME:-~/.local/state}/meridian-flow/check-failures.jsonl`
(outside the repo so the log survives worktree removal; override with
`CHECK_FAILURE_LOG` or set `CHECK_FAILURE_LOG=0` to disable). It appends
`--changed origin/main` to unit tests unless `CHECK_FULL=1` is set (which also
forces `check:db` to run the full DB suite). `run-check-group.mjs` runs one group
(`static`, `typecheck`, or `test`, always full unit tests); `pnpm lint` runs
`node tools/ci/run-check-group.mjs static`.
The test group forwards trailing arguments to Vitest; static and typecheck reject them.
Each entry names a root `package.json` script, and both runners call it through `pnpm run`.
`check:db` and `check:pr-body` stay local (`check:db` exits immediately on no-change or docs-only diffs; `check:pr-body` validates the branch's PR body against the template); the `db-tests`
job starts the dev Postgres image, proves migrations from empty and runs the full DB suite,
while `qa-probes` runs the headless [QA probes](../qa/AGENTS.md) in parallel beside it with reduced
CRDT fuzzer seeds (`TWO_EDITORS_SEEDS=4`, `BLOCK_CHANGES_FUZZ_SEEDS=20`;
[Nightly Fuzz](../../.github/workflows/fuzz-nightly.yml) runs the full 20-seed `two-editors` and
100-seed `block-changes-fuzz` nightly and on manual dispatch). `db-tests`, `qa-probes` and `prod-boot` share `.github/actions/start-postgres`,
which caches the built `tools/postgres` image tarball in GitHub Actions cache
keyed on `tools/postgres/**` so steady-state runs load it without hitting Docker Hub
or recompiling `pg_bigm` from source.

Do not cache `node_modules/.cache/tsc` across Actions runs (stale incremental caches across unrelated refs can hide type errors). The pnpm dependency cache is
independent. Local incremental `.tsbuildinfo` files live under `node_modules/.cache/tsc/` per worktree.

## Guide references

`pnpm check:context` checks local Markdown links, including link definitions,
images and heading fragments, in every tracked Markdown file except the import
fixtures. It does not fetch external URLs, but it checks GitHub links into
`haowjy/meridian-flow-docs`: links into `work/` or `archive/` always fail, and
when a local docs checkout is present (`MERIDIAN_DOCS_DIR`, or
`~/.meridian/git/haowjy-meridian-flow-docs`), `main` links under `kb/` must
resolve to an existing path and heading anchor there.

For backticked references in .context pages and AGENTS.md, it checks what the
change removed since its merge base with `origin/main`. It flags a path that
resolved before but no longer does, or an identifier from changed source that
no longer occurs anywhere in tracked source. A bare path resolves from the
page, the nearest package, then the checkout root. Source names match whole
identifiers, including in tests and comments. Names that never existed in
the checkout, such as writer paths and external APIs, need no escape.

## Staged typechecking

`pnpm typecheck:staged` selects work from the Git index. `pnpm typecheck`,
`pnpm check` and CI still check every project with a `tsconfig`.

```text
Git index paths → documentation filter → workspace-graph affected projects and consumers
                                         → parallel incremental tsc --noEmit
```

`tools/ci/typecheck.mjs` skips `.md`, `.mdc`, `.markdown`, `.txt`, `.rst` and colocated
`.context/` knowledge files (including extensionless `TODO` and `FUTURE`) before
starting `tsc`. It does not skip executable MDX outside those knowledge directories. Git's NUL-delimited output and
disabled rename detection preserve deleted paths and both rename endpoints.

`tools/ci/workspace-graph.mjs` reads the workspace graph from `pnpm-workspace.yaml` and
each package's `package.json`, rejects dependency cycles, and adds the edges imports make but no `package.json` declares (`EXTRA_EDGES`:
`tools/dev` and `tools/qa` on the server, `tools/mf` on `tools/dev`). It traverses reverse
dependencies to select affected projects and their consumers. A staged path no project owns
selects every project, the same rule `tools/deploy/plan-deploy.mjs` uses to deploy everything. Each project uses its own `tsconfig.typecheck.json` (when present)
or `tsconfig.json` with `--incremental --tsBuildInfoFile node_modules/.cache/tsc/<project>.tsbuildinfo`.
`TSC_NO_CACHE=1` or `--force` clears the cached `.tsbuildinfo` files for a fresh run.

Selection is not snapshot validation: the index supplies paths, but `tsc`
reads the working tree. Unstaged errors in selected projects
can fail a commit. No files are hidden or stashed.

Ownership is by directory, so an import the graph does not know escapes selection:
`apps/server/server/test-support/` imports `tools/dev/lib/`, and the reverse edge would be a
cycle. `pnpm typecheck` and CI check every project and catch it.

### Staged hook probe recipe

Use an owned worktree with dependencies installed and no staged changes. Save or
restore only your own probe edits. Run `.githooks/pre-commit` for the
whole hook, or `pnpm typecheck:staged` to isolate typechecking.

1. Stage an edit to root `AGENTS.md`, a package README and `.context/TODO`. Expect a skip with no
   TypeScript task. Repeat with an empty index and with unstaged source
   errors: selection must still skip. Unstage and restore the documentation.
2. Stage a source change in `packages/contracts/src/`. Expect contracts and
   its dependent workspace projects, including app and server, but not design-tokens.
3. Introduce `export const probe: number = "wrong";` in a selected source file.
   Expect a real TypeScript diagnostic and nonzero hook exit. Fix it and rerun;
   expect success. Leave the error unstaged with another change in that same
   project staged: expect failure because checks read the working tree.
4. Stage a root tsconfig, `pnpm-workspace.yaml`, dependency patch or
   `packages/tsconfig.package-base.json` change. Each must select all current
   typecheck projects. Run twice to populate/reuse the cache, then change a
   shared compiler option to an invalid value: cached successes must not hide
   the compiler error. Restore it and confirm success.
5. Stage a source deletion and then a cross-project rename. Both source and
   destination projects and their consumers must participate. Repeat with
   spaces and commas in filenames. Rename source to `.md`: the deleted source
   endpoint must still trigger checks. Rename documentation within documentation:
   expect a skip. Restore each probe before the next.
6. Run `pnpm typecheck` with only documentation staged. Expect every project;
   staged selection must not leak into full gates.

## PR body and changelog

`check-pr-body.mjs` requires every template section and validates the structured
`## Changelog` section through `pr-changelog.mjs`. When the diff changes product
source under `apps/` or `packages/` (tests excepted), the body must carry a
screenshot or GIF, or a "Browser: none" claim with its reason. When the diff changes a symbol
fingerprinted by a `*.spec.json` manifest, `## Verification` must include a
`Spec <name>: <why it still holds>` line for each affected spec. `pnpm check` runs
`check:pr-body` concurrently with the other checks: it skips with one line when the branch
has no open PR, `gh` is missing, or GitHub is unreachable; prints failures without failing
`pnpm check` on a draft PR; and fails `pnpm check` on a ready PR. Pass a file path
(`pnpm check:pr-body <body.md>`) to check a body file before posting. `pnpm changelog` runs
`build-changelog.mjs`, which uses that same parser to build Markdown or JSON from
PRs merged into `main`. GitHub results arrive in 50-PR pages; ranged builds stop
once the pages pass their cutoff, while `--all` follows every page. Pass `--input
<file>` to build from saved `gh` JSON. A
malformed section fails the whole build and names its PR rather than silently
omitting an entry, so consumers must check the exit status. Interactive Markdown
uses `$PAGER` or `less -FRX`; pipes, redirects, JSON, and `--no-pager` print directly.

## Vitest configuration

- The one long unit test is the project-tree property test at 300 seeds (42 s of a 47 s run); it runs
  40 seeds by default, starting at a random seed each run (a failure prints
  its seed; replay with `TREE_FIRST_SEED=<seed> TREE_SEEDS=1`). CI runs it in
  its own `quality-tree-property` job with `TREE_SEEDS=300`.
- Peak memory is roughly `base + workers × module graph`: it tracks worker count
  far more than file count. Measured on a 24-core host: unit 3.0 GB at 8 workers, 4.0 GB at 12,
  6.7 GB and a flake at 24; DB 3.5 GB at 4 fork workers, 6.0 GB and a settlement flake at 8.
- Vitest 5 does not pass the root config's `test` options to projects that are
  config files, and a project's own `maxWorkers` default is every core. Every
  project config spreads `sharedTest` from `tools/ci/vitest-shared.ts` (worker cap,
  pool, shuffle); a new project config must do the same. One that forgets stops the
  run: `Projects "b" and "a" have different 'maxWorkers' but same 'sequence.groupOrder'`.
  `apps/server/vitest.db.config.ts` does not spread it: it needs `pool: "forks"` and
  its own hooks, and takes only `databaseWorkers` from the same file.
- Contracts, markup, document-model, prosemirror-schema, thread-client, `tools/mf`,
  `tools/dev`, and DB suites reuse worker module caches (`isolate: false`): no module or
  global mocks there. `apps/app` and `apps/server` split unmocked tests (`isolate: false`)
  from `vi.mock` files (`vitest.isolated.config.ts`, `isolate: true`), enforced by
  `tools/dev/vitest-isolate-boundary.test.ts`. Keep test data and connections instance-owned;
  DB rollback/FK resets, not fresh module loading, isolate persisted state.
- `pnpm check` selects unit tests with `vitest --changed`, which follows only the module
  graph. A test that reads repository files imports them (`?raw` for one file,
  `import.meta.glob` with `query: "?raw"` for a tree), so a change to them reruns it; a
  file read by path, such as fixtures or the built-in pack archives, must match
  `forceRerunTriggers` in `vitest.config.mts` and `apps/server/vitest.db.config.ts`, which
  reruns every test. Rules that scan source for forbidden imports belong in Biome
  (`noRestrictedImports`), which always checks every file. The triggers leave out Vitest's
  default `**/package.json`: dependency changes reach `pnpm-lock.yaml`.
- Unit and DB runs shuffle files and cases by default. Vitest reports the seed
  on failure. Replay it with `pnpm test --sequence.seed=<n>` or
  `pnpm test:db --sequence.seed=<n>`.

## Runtime verification

Run from an owned checkout with dependencies installed:

```sh
node tools/ci/run-check-group.mjs static
node tools/ci/run-check-group.mjs typecheck
node tools/ci/run-check-group.mjs test --shard=1/2
node tools/ci/run-check-group.mjs test --shard=2/2
pnpm check
```

For coverage-drift proof, temporarily add a script that prints a marker and an entry naming it with
`group: "static"` to `tools/ci/checks.mjs`. Run `pnpm check` and the static group
and observe the marker. Make it exit nonzero and confirm both runners propagate
failure. Restore both files afterward.

For the required-status contract, push a temporary failing unit test to a branch and
start CI on it by hand (`gh workflow run CI --ref <branch>`); CI does not run on PRs. Wait for it and inspect `gh run view <run-id> --json jobs`: the failing shard
and `quality` must both report `failure`, not `skipped`. Revert the temporary
commit, push, and rerun it until all jobs are green. Record both run
URLs and each job's start/end timestamps. This real Actions probe covers the
dependency aggregation and `always()` behavior a local shell test cannot prove.

For shard coverage, run the unsharded test group and both shard commands with
`--reporter=json --outputFile=<unique-file>.json`. Compare the `name` values in
`testResults`: the shard sets must be disjoint and their union must equal the
unsharded set. Compare summed test counts too. Keep evidence outside the checkout.
Vitest partitions by file count, not measured duration; record each Actions
job's duration before considering a custom balancer.
