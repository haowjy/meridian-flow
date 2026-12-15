---
name: Issue
about: Something goes wrong for writers or developers, or is missing
---

<!-- Show the problem as it is on main, for a reader who knows nothing about
     this area. The PR that fixes it starts from these sections, which match
     PULL_REQUEST_TEMPLATE.md. Delete a section only when it can't apply. -->

## Why

<!-- What goes wrong or is missing, who it hurts and how often, and what
     should be true instead. -->

## Examples

<!-- Walk it through as a writer meets it:
     - Setup: the commit, how to start it (`pnpm dev`, provider), seed data.
     - Steps: numbered, driving the running app.
     - Visuals (required whenever the issue is visible in the UI or editor): attach
       screenshots or a short video showing the problem as it appears on main,
       uploaded with `gh issue create --attach` or `gh issue edit --attach`.
     - Expect: what main does, and what it should do.
     Paste errors and output verbatim. If you couldn't reproduce it, say what
     you saw and what you tried. -->

### <what goes wrong>

1. Setup: ...
2. ...
3. Expect: main ... It should ...
4. Visual: <!-- Attach a screenshot or short video showing the issue where applicable (`gh issue create --attach` / `gh issue edit --attach`). Remove only for non-visual/server-only issues. -->

## Benchmarks

<!-- When it's slow, or the fix could change the speed of a writer-facing
     path: the machine, workload, commit and method, then the timings. A count
     of round trips read from the code is not a timing; label it as such. -->

## Where to start

<!-- The files and functions involved, and what you ruled out. -->

## Done when

<!-- The check that shows it's fixed. -->
