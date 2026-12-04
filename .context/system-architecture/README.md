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

A box with an `Opens` line links to another level page (System before Code), tracing a path such as `System › Server › conversation`.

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

Run `pnpm check:atlas` after editing; `pnpm check` runs it too. It checks links,
coverage, service pages, state machines, solid code arrows and dependency rows. Coverage includes
each app’s top-level source directories and the feature, app core and server domain directories below them.
[The engine README](../../tools/atlas/README.md) gives the full page and config format.
Fix the engine in the atlas skill, then copy it here unchanged.

- **A change that adds, removes or moves something the map names** (a package, a domain, a feature
  directory, or a boundary between them) **updates the map in the same commit.** So does a change
  that adds a state machine page: list it in the index, then on a box.
- **Adding a service** (a new directory under `apps/`) takes one box on `system.md` with an `Opens`
  line, and one page named after the app (for example, a worker app would get a worker page) whose boxes cover its code;
  its groups' pages are `worker-<group>.md`. `tools/` holds no services and is outside this rule.
- **A change that changes a writer journey updates that journey in the same commit.**
- **A new runtime tie is a regression.** Never add a runtime row to `dependencies.md`; delete it with its import. The domain rules need no row: `pnpm check:domains` enforces them.
- **Keep words and arrows true at run time:** read the box you touched and ask whether its words
  and its arrows still match the code.

### Page shapes

- **Level:** a Mermaid flowchart plus one `## <box id>` per non-note box.
  Keep the first paragraph short; it labels the box in the details panel.
  Context boxes use `See`; groups use `Opens` instead of `Paths`. Entries under
  `Paths` are relative to the repository root.
  A solid arrow between code boxes requires a value import. For a callback,
  port or type, use a dotted arrow and say what is handed in.
- **Flow:** a sequence diagram and a short numbered list below it.
  Participants use box IDs. Disambiguate with `<page>-<id>` and a display
  name, such as `participant server-routes as routes`.
- **Journey:** one section per step with `Does:` and `Sees:` paragraphs,
  plus `Map` links to the relevant boxes or flows. Link lifetime rules under
  `Machines`.
- **Dependencies:** the checked import rules and existing exceptions.
  Don't turn a new runtime tie into another exception.

### Format examples

````markdown
# Server

One paragraph: what this level is, shown to the reader above the diagram.

```mermaid
flowchart LR
  routes["routes<br/><small>take the request</small>"]:::module
  runtime["runtime<br/><small>runs a turn with the model</small>"]:::domain
  writing["writing<br/><small>drafts and edits</small>"]:::group
  routes -->|"1. sends the message"| runtime
  runtime -->|"2. writes a draft"| writing
```

## runtime

Runs a turn: one line (it also shows in the box list).

Add a constraint only if readers cannot get it from the code.

- Kind: domain
- Paths: `apps/server/server/domains/runtime`
- Docs: [CONTEXT](../../apps/server/server/domains/runtime/.context/CONTEXT.md)
- Machines: [runtime](../../apps/server/server/domains/runtime/.context/state-machines.md)
- Drift: where the docs and the code disagree

## writing

Drafts and edits.

- Kind: group
- Opens: [Server: writing](server-writing.md)
````

````markdown
# A message becomes an edit

Intro: what the flow starts from and ends with.

```mermaid
sequenceDiagram
  participant app
  participant file-policy
  app->>runtime: sends the message
  runtime->>file-policy: asks for a grant
```

1. The writer sends a message from [app](../app.md#client).
2. [runtime](../server.md#runtime) asks [file-policy](../server.md#file-policy).
````
