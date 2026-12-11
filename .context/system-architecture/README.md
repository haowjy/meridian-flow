# Architecture map

How Meridian Flow is built. It is a writing app for long fiction: a writer edits a manuscript in
the browser and works on it with a model in chat, and both edit the same documents at once.
Product words are in the [glossary](../glossary.md).

Every page is Markdown, so it reads on GitHub as it does in any Markdown viewer; a level page and a flow
draw their picture in Mermaid.

## The pages

A level page is a picture of parts and what moves between them, not of imports, with about 12
boxes at most. Where a page has one main path, its arrows are numbered.

- [System](system.md): what runs, and what happens when a writer sends a message.
- [Code](code.md): the apps and packages as layers. Its arrows mean "uses" and carry no numbers.

A box with an `Opens` line drills into a child level page (for example, `System › Server › conversation`).

## Beside the pages

- [Server](server.md), [App](app.md) and [www](www.md) open from their boxes on System and Code.
  Server and App groups open child pages named `server-<group>.md` and `app-<group>.md`.
- [Journeys](journeys/index.md): what a writer does and sees, step by step, linked to the boxes and
  state machines behind each step.
- [Flows](flows/index.md): the calls underneath a journey step, as sequence diagrams.
- [Dependencies](dependencies.md): the import rules, and where the code breaks them.
- [State machines](../state-machines/index.md): pages that sit beside the code they describe. A box
  links each one.

## Editing

Run `pnpm atlas` and open [the viewer](http://localhost:4848/atlas/). It runs on
loopback, outside the app's dev server, and can show tracked source. It is not
part of the app build or its dev tunnels. Pass a port as the last argument to
`pnpm atlas` if 4848 is in use.

Run `pnpm check:atlas` after editing (`pnpm check` runs it too). [The engine README](../../tools/atlas/README.md) gives the full page and config format; fix the engine in the atlas skill, then copy it here unchanged.

- **A change that adds, removes or moves something the map names** (a package, a domain, a feature
  directory, or a boundary between them) **updates the map in the same commit.** So does a change
  that adds a state machine page: list it in the index, then on a box.
- **Adding a service** (a new directory under `apps/`) takes one box on `system.md` with an `Opens`
  line, and one page named after the app (`apps/worker` → `worker.md`) whose boxes cover its code;
  its groups' pages are `worker-<group>.md`. `tools/` holds no services and is outside this rule.
- **A change that changes a writer journey updates that journey in the same commit.**
- **A new runtime tie is a regression:** see [Dependencies](dependencies.md). Domain import rules are enforced by `pnpm check:domains`.
- **Keep words and arrows true at run time:** read the box you touched and ask whether its words
  and its arrows still match the code.
