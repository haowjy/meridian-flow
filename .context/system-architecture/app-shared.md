# App: shared

Small shared parts. Chat messages, the text viewer and the model-request inspector render their text through `rich-content` (1), which turns it into a document with the markup codec (2) and draws it with `components` (3). `lib` holds the helpers, including the optimistic send, and `hooks` the small React hooks. Back to the [app](app.md).

```mermaid
flowchart LR
  components["components<br/><small>UI primitives and the composer</small>"]:::module
  hooks["hooks<br/><small>small shared React hooks</small>"]:::module
  lib["lib<br/><small>utils, i18n, the optimistic send</small>"]:::module
  rich-content["rich-content<br/><small>Markdown through the markup codec</small>"]:::module
  conversation["conversation<br/><small>chat</small>"]:::context
  documents["documents<br/><small>editor and draft review</small>"]:::context
  core["core<br/><small>the editor core</small>"]:::context
  client["client<br/><small>HTTP clients</small>"]:::context
  conversation -->|"1. renders a message with"| rich-content
  rich-content -->|"2. uses the document codec bridge in"| core
  rich-content -->|"3. draws with the primitives in"| components
  hooks -->|"uses helpers from"| lib
  lib -->|"keeps optimistic thread state in"| client
```

## components

Shared UI: primitives, link chips and notices.

`ui/` holds the primitives (buttons, menus, lists and rows, pickers, the phone shell); `app/` holds link chips, notices and the failure toast.

- Kind: module
- Paths: `apps/app/src/components`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md)
- Drift: No written dependency rule covers the app's layers, and imports run both ways between them: `client` imports `features/project` and `features/chat`, `core/editor` imports `components` and `client`, and `rich-content` imports `features/project`.

## hooks

Small shared React hooks.

Pointer type, the phone shell, text size, theme, a ticking clock (`useClock`) and scroll-edge detection. No server state.

- Kind: module
- Paths: `apps/app/src/hooks`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md)

## lib

Helpers: utils, i18n and formatting.

Mount addresses (`packages/contracts/src/address.ts`), document links and thread titles.

- Kind: module
- Paths: `apps/app/src/lib`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md)

## rich-content

`Markdown` and `DocumentMarkdown`: render text through the markup codec.

Chat messages, the text viewer and the model-request inspector render through it, so they show the same text the same way. A draft under review is painted by the editor's own extensions instead.

- Kind: module
- Paths: `apps/app/src/rich-content`
- Docs: [CONTEXT](../../apps/app/src/rich-content/.context/CONTEXT.md), [AGENTS](../../apps/app/src/rich-content/AGENTS.md)

## conversation

Chat and Agents.

The group of `chat` and `agents`.

- Kind: context
- See: [conversation](app.md#conversation)

## documents

Editor and draft review.

The group of `editor`, `draft-review` and `links`.

- Kind: context
- See: [documents](app.md#documents)

## core

The editor core.

The group of the editor session, transport, tree list, uploads and completion.

- Kind: context
- See: [core](app.md#core)

## client

Talking to the server.

HTTP clients, query hooks and the thread store.

- Kind: context
- See: [client](app.md#client)
