# CI checks

[CI](../../.github/workflows/ci.yml) runs on manual dispatch, or when Deploy Staging calls it,
and its four parallel quality jobs are:

- `quality-static`: Biome lint (`lint:biome`), debug probes, slop lint, the comment check, i18n, the Nx graph, the architecture map and PR-body checks.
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
[body.md]` checks a draft or the branch's open PR; it is the last step of
`pnpm check`, which skips it before a PR exists. `pnpm changelog` runs
`build-changelog.mjs`, which uses that same parser to build Markdown or JSON from
PRs merged into `main`. GitHub results arrive in 50-PR pages; ranged builds stop
once the pages pass their cutoff, while `--all` follows every page. Pass `--input
<file>` to build from saved `gh` JSON. A
malformed section fails the whole build and names its PR rather than silently
omitting an entry, so consumers must check the exit status. Interactive Markdown
uses `$PAGER` or `less -FRX`; pipes, redirects, JSON, and `--no-pager` print directly.

## Test budget ratchet

There is no target case count. `tools/ci/test-budget-reporter.ts` runs inside
every unit and DB run and compares the **expanded case count per test file**
(every `it`, every `it.each` / `describe.each` row) against
`tools/ci/test-case-baseline.json`.

- A file that has grown, or a test file that is missing from the baseline, fails
  the run. Growth is allowed but must be declared: refresh with
  `TEST_BUDGET_UPDATE=1 pnpm test` (or `pnpm test:all` for both suites) so the
  change is a reviewable line instead of silent drift.
- Comparison is per file rather than per run because CI shards the unit suite
  across two jobs and neither job sees the whole suite. Counts come from
  collection (`allTests()`), so skipped cases and `it.each` rows count.
- The same reporter prints the run wall time and warns when it exceeds
  `TEST_DURATION_REFERENCE_SECONDS`: 150 for the unit suite, 600 for the DB
  suite (a serial DB run pays the sum of every test; CI runs it on 3 workers).
  The warning never fails the run. Wall time tracks the machine
  and the worker count, not only the suite, so identical work has measured 45 s to
  104 s on the unit side and 89 s to 322 s on the DB side. Read it as a signal to
  check what changed, not as a gate.
  A local `pnpm check` on 24 cores takes about a minute and the DB suite about 35 s. The one
  long unit test was the project-tree property test at 300 seeds (42 s of a 47 s run); it runs
  40 seeds by default, starting at a random seed each run (a failure prints
  its seed; replay with `TREE_FIRST_SEED=<seed> TREE_SEEDS=1`). The CI test jobs set
  `TREE_SEEDS=300`.
- It also samples RSS across the whole process tree (descendants included, so a
  `forks` pool's children count) and enforces `TEST_MEMORY_CEILING_MB` (default
  4096) **on every run except a refresh**: a `TEST_BUDGET_UPDATE=1` run writes
  the baseline and returns before both the growth and memory checks. Memory
  blocks everywhere else because it is a property of the suite, not of the
  machine's load. Known peaks: unit 3.0 GB at 8 workers,
  DB 3.5 GB at 4 fork workers; the DB suite reaches 6.0 GB at 8 workers, so an
  eight-worker local DB run will trip the ceiling — that is the intended signal.
- The DB suite is not sharded, but it uses the same baseline file so one number
  covers both suites. A unit-only or DB-only refresh merges rather than replaces,
  and drops entries whose file no longer exists.
- When two branches conflict on the baseline, merge it per file key, three-way
  against the merge base (take whichever side changed a key; if both changed
  it, the refresh decides). Then refresh on the merged tree
  (`TEST_BUDGET_UPDATE=1 pnpm test:all`) and check that the refresh diff
  touches only test files the incoming branch changed; any other line is growth
  no one declared. A plain run, or CI, then enforces the memory ceiling.

- Peak memory is roughly `base + workers × module graph`: it tracks worker count
  far more than file count, so deleting tests won't lower it. Measured on a
  24-core host: unit 3.0 GB at 8 workers, 4.0 GB at 12, 6.7 GB and a flake at
  24; DB 3.5 GB at 4 fork workers, 6.0 GB and a settlement flake at 8.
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

## Slop lint

`pnpm check:slop-lint` keeps six common agent mistakes out of new TypeScript:

- an empty `catch` block or a `.catch(() => null | undefined | [] | {} | false)`;
- a new `biome-ignore` or TypeScript suppression comment;
- a `D<number>` or `W<number>` decision ID in a comment.
- a middle dot (`·`) used to separate facts in a string, template text or JSX
  text. Use layout, weight or muted color in UI, and a sentence or parentheses
  in text.
- in a `.tsx` file, an element with `text-xs`, `role.rowSecondary` or an arbitrary size
  (`text-[12px]`) written inside a menu row:
  the children of a menu item (`DropdownMenuItem` and its checkbox, radio and sub-trigger
  siblings, their `ContextMenu` and `EditorMenu` forms, `SelectItem`), of an element styled with
  `dropdownRowVariants(...)`, or of a `SuggestionMenu` row's `content`. It sits 1px above the
  label's baseline: pass the words as the row's `note`, or wrap them in `LabelNote`. A column
  (`flex-col`) or a baseline-aligned line (`items-baseline`) inside the row is skipped. The rule
  reads only what is written inside the row, so a small span inside a component the row renders
  (`<SlashRow />`) or passed in through a prop isn't seen, and neither is a row drawn by a
  component whose name isn't in the list (a wrapper or an alias of `DropdownMenuItem`).
- in a `*.test.ts(x)` file, a fixed real-time wait (`setTimeout(resolve, 50)`,
  `await sleep(50)`) or an assertion on the wall clock (`expect(elapsed)
  .toBeLessThan(50)`). These pass or fail with the machine's load. Wait for the
  event itself or use fake timers; a file that calls `useFakeTimers` is skipped.
  `setTimeout(resolve, 0)` only yields a tick and isn't a finding, and a timer
  whose delay is a named constant isn't detected.

The checker uses the TypeScript AST for catch expressions, timing, middle
dots and menu rows, and the TypeScript comment scanner for suppressions and decision IDs. The
first five rules exclude test files and test support/fixture/conformance
directories, plus generated `.gen.ts`, `.generated.ts`, `dist` and `build`
paths; the timing rule reads only `*.test.ts(x)` files. Decision IDs inside
inline code and `@W<number>` handles are not findings.

The committed `tools/ci/slop-lint-baseline.json` records the existing findings
by source path and trimmed source line. A finding already in the baseline is
allowed; a new or changed finding fails with the repair to make. A deleted
finding also makes the check fail until the baseline records the reduction.
This keeps the check focused on new code without hiding the old debt, and
prevents the baseline from growing. After removing findings, run:

```sh
pnpm check:slop-lint --update-baseline
```

The refresh refuses to write when it sees a new finding, so a baseline can
only shrink. The one exception is a category missing from the file: its first
refresh records its current findings, so adding a rule doesn't mean fixing all
of its old cases at once. If an intentional case cannot be rewritten, put a reasoned,
colocated exception in the source instead of adding it to the baseline:

```ts
// slop-lint: allow swallowed-error detached cleanup owns its own reporting
void close().catch(() => undefined);
```

The category must be `swallowed-error`, `suppression`, `decision-id`,
`middle-dot`, `row-note`, or `test-timing`; the reason is required, and the checker fails on
an exception that no longer matches a finding. Every failure says what to do:
handle or surface the error, fix the type or lint error, delete the decision ID,
separate facts with spacing, weight or muted color in UI and with a sentence or
parentheses in text, or wait for the event instead of the clock. A middle-dot
finding has no exception: rewrite the text.

## Comment check

`pnpm check:comments` fails when a change adds a prose comment, or changes the words of one,
in any tracked script file (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`).
Adding one is allowed but deliberate:

```sh
pnpm check:comments --update-baseline
```

records the tree in `tools/ci/comment-baseline.txt` and prints the lines it added; the
reviewer questions each one. The failure names each new comment and states the rule from
`AGENTS.md`.

It counts what the TypeScript parse tree calls a comment (the walk it shares with slop lint
in `source-comments.mjs`), so `//` inside a string, template or URL is not one, and adjacent
whole-line `//` comments are one comment. Skipped:

- a comment that is only a directive a tool reads, with its argument: `/// <reference`,
  `@vitest-environment jsdom`, `@jest-environment …`, `@vite-ignore`, `@__PURE__`,
  `@jsxImportSource …`, `@jsxRuntime …`, `@ts-check`, `prettier-ignore`,
  `v8`/`c8`/`istanbul ignore [next N]`, webpack magic comments, `@refresh [reset]`,
  `@generated`. Any other words in the comment, after the directive or on another line, make
  it prose;
- a comment that starts with a suppression or an exception (`biome-ignore`, `@ts-ignore`,
  `@ts-expect-error`, `@ts-nocheck`, `slop-lint: allow`), reason included: slop lint counts
  those;
- in a JavaScript file, a `/** */` block whose every line is a bare type tag that TypeScript
  reads (`@type {T}`, `@param {T} name`, `@returns {T}`, `@typedef`, `@template`, `@import`
  and the like). A description after a tag, any other tag (`@see`, `@deprecated`) or a line
  of prose makes the whole block prose;
- `node_modules`, `dist`, `build`, `vendor`, `migrations` and `locales` directories, and
  `.gen` and `.generated` files.

The baseline has one line per comment, `path<TAB>words`, with the words whitespace-collapsed
and the comment markers stripped, sorted. A comment passes when its exact words are in the
baseline as often as the tree has them, in any file, so a moved file or function passes and
an edited comment is a new one. The check never writes: deleting a comment passes and leaves
its line behind, which can only admit those exact words again; the next
`--update-baseline` drops it. Per-file or per-area counts would be smaller but let one comment
grow or stand in for another without a baseline diff.

`.gitattributes` merges the baseline with `merge=union`, which only a local `git merge`
reads: GitHub's server-side merge ignores it. When two PRs add baseline lines next to each
other, GitHub shows the second as conflicting and refuses to merge it. Resolve it locally:

```sh
git merge origin/main     # the union driver keeps both sides' lines
pnpm check:comments
git push
```

A union merge never drops a line either side added. It can keep a line one side deleted (a
stale line, harmless as above) and collapses the same line added by both sides into one,
which makes the check fail and ask for `--update-baseline`.
