# CI checks

[CI](../../.github/workflows/ci.yml) runs on manual dispatch only,
and its four parallel quality jobs are:

- `quality-static`: Biome lint (`lint:biome`, including `noConsole` debug-probe rules), i18n (`check:i18n`), the Nx graph (`check:graph`), the atlas (`check:atlas`: map links, coverage and imports), guide references (`check:context`), and the server domain imports (`check:domains`: no cycle between domains, and a domain reaches another only through its `index.ts`).
- `quality-typecheck`: typecheck, with runner-local Nx caching only.
- `quality-test-1` and `quality-test-2`: the default unit test projects, using
  Vitest `--shard=1/2` and `--shard=2/2` on the same `test` script.

Each job installs Node (pinned in the workflow), pnpm, and Bun (`oven-sh/setup-bun` reading
`.tool-versions`): Bun runs the TypeScript scripts the checks invoke.

Lint and the small checks share a runner because together they take seconds,
not minutes. The `quality` aggregate depends on all four jobs, runs
under `always()`, and fails unless every dependency succeeded. The jobs are explicit rather
than matrix children so the aggregate checks each result directly, including
after partial reruns. A failing group does not cancel the others.

`package.json`'s `scripts.check` remains the local full gate and the source of
truth. `run-check-group.mjs` reads its `pnpm <script> && ...` chain and invokes
those same named scripts; `pnpm lint` runs the static group via
`node tools/ci/run-check-group.mjs static`. The test group forwards trailing arguments to that
script; static and typecheck reject them. New steps automatically join `quality-static` and `pnpm lint`.
Unsupported chain syntax or a missing isolated/DB step fails explicitly.
`check:db` stays local; CI's separate `db-tests` job provisions Postgres,
forces the DB suite, then runs `pnpm test:probes`, the self-contained database probes in
`tools/qa/probes/` (under a minute, each killed and failed after five), inside a `db-tests` job
that sets `timeout-minutes: 30`, several times its usual run. Every job sets `timeout-minutes` that
way. It starts the Postgres server preinstalled on its pinned
runner image, so it pulls nothing from a registry. Migration checks and the two app boot jobs are unchanged.

Do not cache `.nx` outputs across Actions runs. The pnpm dependency cache is
independent. Local target caches include the shared configuration inputs below.

## Locale catalogs

Missing compiled messages can show raw message IDs instead of copy in the app,
so the check covers both source catalogs and compiled runtime catalogs.

`pnpm check:i18n` extracts and compiles catalogs in a temporary directory outside
this checkout, then compares them with the working files. It seeds translations
from the app's configured catalogs and formats compiled output through Biome's
stdin interface. The check never writes live catalogs: writing and restoring them
would trigger dev-server reloads and could overwrite an edit made during the run.
Concurrent edits can report drift; rerun the check after finishing the edit.

To update catalogs, use the explicit `lingui:extract` and `lingui:compile`
commands in the [locale guide](../../apps/app/src/locales/README.md).

## Guide references

`pnpm check:context` checks tracked .context pages and AGENTS.md files for
stale backticked paths and source names. It also checks local Markdown links,
including link definitions, images and heading fragments, in those pages and
in docs. It does not fetch external URLs or scan the import fixtures.

Write paths relative to the page, the nearest package or the checkout root.
For a directory, include a slash to distinguish it from an ordinary word. A
link's destination supplies the path; its label can stay short. Symbol checks
look for a whole identifier in tracked source, not whether it is exported
or used by a particular caller. If an external symbol, generated path or
fixture name looks like a checkout reference, put
`<!-- context-ref: ignore -->` immediately after that code span. Leave enough
context in the sentence to show why the name is intentional.

Pages over 800 prose words warn without failing. The pre-commit hook prints
guides with links to staged source paths, including the old path of a rename.
It reads the working copies of the guides and never fails the commit.

## Staged typechecking

`pnpm typecheck:staged` selects work from the Git index. `pnpm typecheck`,
`pnpm check` and CI still select every project with a typecheck target.

```text
Git index paths → documentation filter → Nx affected projects and consumers
                                         → configured typecheck targets
```

The runner skips `.md`, `.mdc`, `.markdown`, `.txt`, `.rst` and colocated
`.context/` knowledge files (including extensionless `TODO` and `FUTURE`) before
starting Nx. It does not skip executable MDX outside those knowledge directories. Git's NUL-delimited output and
disabled rename detection preserve deleted paths and both rename endpoints.
Nx receives paths on stdin, not a shell-expanded or comma-separated argument.
A filename containing a newline selects all projects because Nx's stdin
protocol cannot represent it.

Nx owns dependency traversal and filters the result to projects exposing the
requested target. Each target retains its tsconfig, cache and normal failure
handling. `NX_EXCLUDE_PROJECTS` remains an explicit comma-separated override for
both full and staged commands; normal hooks and CI do not set it.

Selection is not snapshot validation: the index supplies paths, but Nx's graph
and target commands read the working tree. Unstaged errors in selected projects
can fail a commit. No files are hidden or stashed.

`nx.json`'s `sharedConfiguration` input governs both broad selection and cache
invalidation: root configuration files, package-manager settings, shared package
tsconfigs, dependency patches and the target runner. Add future shared compiler
or dependency inputs there, not to a second list in the hook. Project-local
configuration follows the project's normal dependency graph.

### Staged hook probe recipe

Use an owned worktree with dependencies installed and no staged changes. Save or
restore only your own probe edits. Run `pnpm exec lefthook run pre-commit` for the
whole hook, or `pnpm typecheck:staged` to isolate typechecking.

1. Stage an edit to root `AGENTS.md`, a package README and `.context/TODO`. Expect a skip with no
   Nx or TypeScript task. Repeat with an empty index and with unstaged source
   errors: selection must still skip. Unstage and restore the documentation.
2. Stage a source change in `packages/contracts/src/`. Expect contracts and
   its dependent Nx projects, including app and server, but not design-tokens.
   Compare with:

   ```sh
   printf 'packages/contracts/src/index.ts\n' | pnpm nx show projects --affected --stdin --withTarget=typecheck --json
   ```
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
screenshot or GIF, or a "Browser: none" claim with its reason. Locally, `pnpm check:pr-body
[body.md]` checks a draft or the branch's open PR on demand. `pnpm changelog` runs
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
  its seed; replay with `TREE_FIRST_SEED=<seed> TREE_SEEDS=1`). The CI test jobs set
  `TREE_SEEDS=300`.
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
- Contracts, markup and DB suites reuse worker module caches: no module or
  global mocks there. Keep test data and connections instance-owned; DB
  rollback/FK resets, not fresh module loading, isolate persisted state.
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

For coverage-drift proof, temporarily add a named script that prints a marker
and append `&& pnpm <name>` to `scripts.check`. Run the static group and observe
the marker. Make that script exit nonzero and confirm the runner propagates
failure. Change the appended command to unsupported shell syntax and confirm
the partition refuses it. Restore `package.json` after each probe.

For the required-status contract, push a temporary failing unit test on a non-draft
PR. Wait for CI and inspect `gh run view <run-id> --json jobs`: the failing shard
and `quality` must both report `failure`, not `skipped`. Revert the temporary
commit, push, and require all jobs green before marking ready. Record both run
URLs and each job's start/end timestamps. This real Actions probe covers the
dependency aggregation and `always()` behavior a local shell test cannot prove.

For shard coverage, run the unsharded test group and both shard commands with
`--reporter=json --outputFile=<unique-file>.json`. Compare the `name` values in
`testResults`: the shard sets must be disjoint and their union must equal the
unsharded set. Compare summed test counts too. Keep evidence outside the checkout.
Vitest partitions by file count, not measured duration; record each Actions
job's duration before considering a custom balancer.
