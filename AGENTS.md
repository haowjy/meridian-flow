# Meridian Flow — Agent Instructions

Terms: [Flow glossary](.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [app rules](apps/app/AGENTS.md)
- [server rules](apps/server/AGENTS.md)
- [local gates](package.json)

This codebase is yours: what it's for and how it's built are your call, and you'll keep building on it.

## Mission

**Writers should spend their time writing, not fighting their tools.** The
audience is fiction writers producing 100+ chapter web serials at 5,000–10,000+
words a day, who need Scrivener-scale power without its complexity.

**Trust the user and the LLM, and make changes easy to review.** Both change
documents, often at once, and their writes land: no approval gates, refusals or
"safety" friction. The user is protected by seeing what changed and being able to
take it back. In the app, teach a concept once, then show state, not standing
explanations. See [trust the LLM][trust-llm] and [trust the user][trust-user].

**The server never says no.** Anything that edits a project is a client: the writer's browser
tab, their other device, an AI agent running on the server. A client shows its edit at once and
sends it, and the server stores it as sent, with no refusal and no check against attacks. When
two edits clash, a fixed rule settles them, and every client runs the same rule, so every screen
agrees without asking: two documents given one name both keep it, and moving a deleted document
brings it back. Nobody resends anything, and an agent is never told to re-read and try again. A
design that needs a refusal is a design to replace. The server still checks who is signed in,
and runs everything that costs money.

**Minimize refusals and friction for writers and agents.** Don't drop input, break a selection,
block an action, or flash a false error while someone is working. Accept the work immediately
and keep it moving; only surface a failure when something actually failed and needs attention.

## Engineering

**Choose the simpler system, not the smaller change.** When a case doesn't fit, change the
design so it does instead of adding a branch, flag or special case to the old one. Judge a
choice by the code it leaves: a bigger change, or more deletion, is the right one when less is
left to understand and the next change gets easier. Fix structural debt in the same PR,
whatever its size: refactor, delete dead code and simplify without asking. A found fix too
large for the PR gets its own PR now; an issue is only for a fix that needs a product decision
or is a project of its own.

**Fix the root cause.** Gather the problems a probe, a review or the owner finds, trace each to its
root cause, and fix the cause, not the symptom: no guard, retry or special case where the
problem showed up. When the cause is the design, redesign it so the case can't happen, even if
that means a different system. Several problems often share one cause; fix it once. Timing races
and rare edge cases are notes, not blockers: spend no code on them. One that loses a writer's
work, money or access points to a structural cause: find and fix that.

**One way to do one thing, so the app feels consistent.** The same situation behaves and
looks the same wherever the writer meets it: an action the server hasn't answered yet, a
failure, an Undo, a list, a picker. A state machine takes one of the shapes under Patterns in
[the index](.context/state-machines/index.md), and a screen uses the shared component where one
exists. Before adding a state or a component, check whether an existing one already covers the
case. A second way to do the same thing is structural debt: fix it by moving every use onto
one.

**Optimistic UI.** The writer sees the result of their action at once, and failure
shows on the thing they did. **Navigate first:** every destination change goes to
the new screen immediately and does its work in the background. Where only the
server can assign the address, [apps/app](apps/app/AGENTS.md) says how to wait.

**Writer primitives.** A **Space** is a body of work; the code and API call it a
**Project**. A **Work** is a task-scoped
editing context in it: it groups chats, owns shared drafts, and holds `.meridian/scratch/`
context. See [Work][work].

**Layering.** Apps are thin shells over `packages/` and
`apps/server/server/domains/`. Domain logic depends on ports, never concrete
adapters. Use package public exports. Architecture:
[.context/CONTEXT.md](.context/CONTEXT.md).

**Shared runtime.** Code that other products use as well lives in the [`meridian-runtime` repository](https://github.com/haowjy/meridian-runtime). It is one package published to npm as `@meridian-flow/runtime` (pinned in the pnpm catalog), with a
subpath entry per part: the model gateway (`@meridian-flow/runtime/gateway`), then the MCP client. Flow
manages it from here. When Flow needs a change there, make it in that repo as its own PR, then move Flow
onto the new version. Nothing specific to Flow goes in it, such as the models Flow offers, their
prices, or the `FLOW_` variables: that stays in `apps/server/server/lib/gateway/`
([wiring](apps/server/server/lib/gateway/.context/CONTEXT.md)).

To try a gateway change here before it is published, follow [the package's AGENTS.md](https://github.com/haowjy/meridian-runtime/blob/main/AGENTS.md#trying-a-change-in-flow-before-it-is-published).

**Diagrams and specs stay current.** The [architecture map](.context/system-architecture/README.md)
draws the system, the code, the writer journeys and the import rules; each state
machine is drawn beside its code, listed in
[the index](.context/state-machines/index.md), and formalized protocols carry a Quint model beside
their code (`*.spec.json`). A change that adds, removes or moves something
the map names, changes a writer journey, or changes a machine's states or transitions updates
its diagram and spec in the same commit. `pnpm atlas` starts the local viewer; `pnpm check:atlas`
and `pnpm check:specs` (both run in `pnpm check`) check the map and spec fingerprints against the
code. When a change touches a fingerprinted transition owner, review or update its Quint model,
re-approve with `pnpm spec:approve <name>`, and add a `Spec <name>: <why it still holds>` line in
the PR body's `## Verification` section. Engine fixes go to the atlas skill,
then copy the engine into `tools/atlas/` unchanged.

**Tooling.** `pnpm` and Biome, never npm. No raw colors outside
`packages/design-tokens`.

**Comments.** Few. Write one only for what the code can't show and a wrong edit
would break silently, at the line it guards. No file headers, no decision ids.

**`.context/` pages pass the same test.** They hold what the code can't show: rules and
decisions with their reason, invariants several files rely on, hidden constraints, state-machine
diagrams and QA probes. They never narrate what the code does, restate its types or tell its
history: that text goes stale with the next change and misleads the reader who trusts it.
When the owner asks how something works, build an explainer
from the current code in the docs repo's `explainers/<topic>/` that shows more than it tells:
screenshots of the running app with callouts pointing at the parts, short videos of it working,
diagrams, and only the words each picture needs, stamped with the commit it describes. Explainers are for people: never treat one as a source.

## Dev environment

Start with `pnpm dev` and find URLs with `pnpm dev:urls`. Each checkout's stack runs on
its own `localhost` ports, and a worktree's are set in its `.env.local`: never assume a port. Setup is in [DEVELOPMENT.md](DEVELOPMENT.md), tool
rules in [tools/dev/AGENTS.md](tools/dev/AGENTS.md). After installing, upgrading or
patching a package, run `pnpm dev:restart`: the dev server doesn't watch `node_modules`. A dev stack belongs to the
session that started it.

**Debug with `./mf`; verify in the browser.** Use `./mf` to reproduce and read
state; [docs/debugging.md](docs/debugging.md) has the rest. Every change a writer sees or relies on, server-only changes included, gets
a prober's `agent-browser` run of the final code before it reaches `main`, with a
video of the run and screenshots of its key states in its PR, uploaded with `gh pr edit --attach`, never committed. A feature built as part PRs into a release branch gets that
run once, on the whole feature after review, not one per part; each part's coder
checks its own screens in the browser. `./mf` output never stands in for it.

**Live model calls go to `deepseek-flash`,** or the mock provider when the model's
output doesn't matter. For a live run set `LIVE_TEST_MODEL=deepseek-flash`: every
model call goes there, whatever an Agent or chat names. Don't call other providers
to confirm a model exists. Model facts come from [models.dev](https://models.dev).

## Build and test

`pnpm check` is the local gate: it runs all checks concurrently and selects unit and DB tests by
change against `origin/main` (set `CHECK_FULL=1` for full unit and DB suites). `pnpm test`,
`pnpm test:db`, and CI run full suites. CI and Vitest details:
[tools/ci/README.md](tools/ci/README.md).

Keep no new test the user didn't ask for (`/testing`); propose one with the risk it guards.
A test you keep asserts what the code produces, not mocks or call counts. See the [QA tooling rules](tools/qa/AGENTS.md) for runnable checks. To reach a QA state, use a
`./mf seed` scenario. Only browser checks stay
as short notes in `.context/qa/` beside their code, indexed in [docs/qa](docs/qa/README.md).
A `.context/` page that
records a redesignable decision may name the tests that pin it; change the decision, change
those tests.

## Git

Documentation-only and comment-only changes need no PR: push them straight to `main`.

Standalone fixes and cleanups merge into `main` without asking once green and approved. A
multi-piece feature or big round uses one integration branch: each piece bases on it and merges in
once `pnpm check` is green (dropping its worktree, stack and processes at once), and one
integration PR carries the round into `main`. Full review and
the prober's browser run happen once on the integration branch, not per piece; hold that
integration PR for the owner's go-ahead, hosted with `pnpm dev --tailscale` when there is UI to
try.

Before any merge into `main`, `pnpm check` (including `pnpm check:context` for guide references
and Markdown links, and `pnpm check:specs` for formal spec fingerprints and Quint models) is green on the final commit, a reviewer (another model
or the owner) has approved it, the prober's browser run is done where "Debug with `./mf`" asks for
one, the regressions the change could cause are exercised on the real system (`/testing`), and the
PR body is reread against the final diff with evidence from that commit. Changes to the database,
to prompt text that DB tests pin, or to the boot path also run `pnpm test:db`, `pnpm test:probes`
and the relevant `pnpm smoke:*` command; `pnpm check` covers only the unit and DB tests related to
the change (`CHECK_FULL=1 pnpm check` runs both full suites). Full CI runs as the release gate in
`Deploy Staging` (`workflow_call`) before deploying and on manual dispatch when the full net is
wanted on a branch. When a
check is added, removed or renamed, update this paragraph and the PR template's Verification
section in the same change.

Open a draft PR as soon as a branch has its first commit, and update its body with each push,
so anyone can see the work's state from the PR. Run `pnpm check` on the draft as you work and
again before marking it ready: non-draft PRs run only the light `PR Lint` workflow (PR-body
validation, no unit or DB tests). The pre-commit hook still checks staged files on commit.
Mark it ready when it's complete.

Write a PR body for a reader who knows nothing about the area, from the
[template](.github/PULL_REQUEST_TEMPLATE.md), and check it with
`pnpm check:pr-body <body.md>`. Its `## Changelog` section is the changelog; never
edit `CHANGELOG.md`.

Never run a bare `git stash` or `git stash pop`: every worktree shares one stash stack, so a pop can
take another agent's entry. Set work aside with a WIP commit on your own branch.

Never switch the branch of a checkout you do not own. Work in a sibling worktree:
`git worktree add ../meridian-flow.worktrees/<name> -b <branch> <base>`.

Clean up as soon as something has done its job, a worktree as soon as its branch
merges, even if a human's shell is still in it: [the
steps](tools/dev/AGENTS.md#cleaning-up). Before handing back, check that nothing you
started is still running.

Work that real writers must not meet before it's done goes in an issue on the **Before launch** milestone. Something
to measure or keep an eye on while we build, such as how fast the database grows or which tool calls fail on
staging, gets an issue labelled `watch`; add what you observe to it as a comment.

Use full GitHub URLs for the [docs repository][meridian-flow-docs], relative links
in this repository.

[meridian-flow-docs]: https://github.com/haowjy/meridian-flow-docs
[trust-llm]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/product/trust-the-llm.md
[trust-user]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/product/copy-and-feedback.md
[work]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/work/index.md
