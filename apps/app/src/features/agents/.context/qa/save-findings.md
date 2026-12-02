# Agent Save findings

Run on a fresh `MODEL_PROVIDER=mock LIVE_TEST_MODEL= pnpm dev` stack. The model does not
need to answer a chat.

1. In a project, copy `mars.toml`, `agents/` and `skills/` from the
   [writing pack v0.11.0](https://github.com/haowjy/creative-writing-skills/tree/v0.11.0)
   to `.agents/packages/writing-pack/`, without its dependencies. To seed a file with
   `./mf`, for example:
   `./mf doc put agents://packages/writing-pack/agents/muse.md --text @agents/muse.md`.
2. In the browser, show the Agents tab via Show sections, open the `packages` folder,
   press Save on the package, and open Saved. On desktop and at 390px, check that
   each repeated Warning has one sentence and a disclosure counting distinct files.
   Expand the `llm-writing` Warning and open one of its files. Check the popover closes,
   the named file opens, and its Notes show only that file's findings.
3. In another package (or the project level's own files), put the same invalid
   field, `effort: 7`, in two separate Agent files and include a valid Agent with
   `models: [probe-missing, mock-llm-v1]`. Save. Check that both broken files have
   their own Not saved mark and the good file saves without a model Warning. Change
   the good file's list to `models: [probe-missing, probe-also-missing]` and save again:
   it saves and has one Warning that it runs on Flow's default. Check that the file
   link comes before the warning text, in the same order as the Errors. Set the list
   to `[probe-missing, {model: mock-llm-v1, no-fallback: true}]` and save again: the
   same Warning appears because the offered entry cannot be picked as the default.
