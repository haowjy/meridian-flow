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
  line, and one page named after the app (`apps/worker` → `worker.md`) whose boxes cover its code;
  its groups' pages are `worker-<group>.md`. `tools/` holds no services and is outside this rule.
- **A change that changes a writer journey updates that journey in the same commit.**
- **A new runtime tie is a regression.** Never add a runtime row to `dependencies.md`; delete it with its import. The domain rules need no row: `pnpm check:domains` enforces them.
- **Keep words and arrows true at run time:** read the box you touched and ask whether its words
  and its arrows still match the code.

### A level page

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

Two or three sentences that orient a newcomer.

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

- **One `mermaid` block, a `flowchart`.** Each line is the `flowchart` header, a node
  `id["Name<br/><small>role</small>"]:::kind`, an arrow, a note link, or a `%%` comment. A label holds only `<br/>` and `<small>`.
- **An arrow** is `a -->|"label"| b`, or `<-->` when data flows back, and points from the side that
  starts the exchange. The label says what moves ("streams the reply"). The main path's labels start
  `1. `, `2. `, … and must run in order on the page; side arrows have no number. An arrow carries
  words, not a kind: do not start a label with a kind (`import: `, `http: `, `sql: `, or similar),
  and keep ordinary imports off the map. A solid arrow between code boxes needs a value import.
  For a port, callback or type instead, draw `-.->` and say what is handed in. A note takes only its dotted link.
- **A note** explains a box in a sentence or two: `note1["text"]:::note`, attached to the box with an
  unlabelled dotted link, `note1 -.- runtime`. A note takes no `##` section, no `Paths` and no `Kind`;
  it must link to a box. GitHub draws it as an ordinary box.
- **A node's id is its section.** Every node has a `## <id>` section on the page and every `##`
  section is a node. A box that belongs to another level, shown for reference, has kind `context`
  and `- See: [label](other.md#id)`.
- **Node kinds** (the class): `person`, `client`, `service`, `store`, `external`, `files`, `domain`,
  `feature`, `module`, `package`, `context`, `group`. A `group` needs `- Opens: [label](child.md)` and takes no `Paths`: its coverage is the paths of
  the boxes on the child page (`server-*` and `app-*` pages).
- **List items:** `Kind` (required, equals the class), `Paths`, `Docs`, `Machines`, `Opens`,
  `Breaks`, `Drift`, `See`, and `Shot` (a screenshot, later). Paths and links must resolve.
- A level page is listed in the pages above, or opened by a group.

### A flow page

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

A participant is a box id. When the same id is on two level pages (`routes` is on both `server`
and `app`), write `<page>-<id>` and give it a display name: `participant server-routes as routes`.
The numbered steps under the diagram link to boxes and state machines, and
[flows/index.md](flows/index.md) lists every flow.

### dependencies.md

The rules in prose, then a table with one row per break: `| from | to | rule | example file |`.
`from` and `to` are named by their last path segment (`runtime`, `lib`, `contracts`, `server`).
`rule` names one of the rules written in prose in [dependencies.md](dependencies.md). Only value
imports count for package-to-app breaks. The runtime table lists individual files and counts type-only
imports too.

### A journey page

A `#` title, a summary, then a `##` section per step with a `Does:` and a `Sees:` paragraph, and
the items `Map` (links to `#<box id>` on a level page), `Machines` and later `Shot`:
[Start a project](journeys/start-a-project.md) is a full example.
