# App: shared

Small shared parts. Chat messages, the text viewer and the model-request inspector render their text through `rich-content` (1), which turns it into a document with the markup codec (2) and draws it with `components` (3). `lib` holds common helpers and `hooks` the small React hooks. Back to the [app](app.md).

```mermaid
flowchart LR
  components["components<br/><small>UI primitives, link chips and notices</small>"]:::module
  hooks["hooks<br/><small>small shared React hooks</small>"]:::module
  lib["lib<br/><small>utils, i18n and formatting</small>"]:::module
  rich-content["rich-content<br/><small>Markdown through the markup codec</small>"]:::module
  test-support["test-support<br/><small>shared fixtures for app tests</small>"]:::module
  conversation["conversation<br/><small>chat</small>"]:::context
  core["core<br/><small>the editor core</small>"]:::context
  conversation -->|"1. renders a message with"| rich-content
  rich-content -->|"2. uses the document codec bridge in"| core
  rich-content -->|"3. draws with the primitives in"| components
  hooks -->|"uses helpers from"| lib
```

## components

Shared UI: primitives, link chips and notices.

`ui/` holds the primitives (buttons, menus, lists and rows, pickers, the phone shell); `app/` holds link chips, notices and the failure toast. Shared CSS lives in `styles/`: app-wide styles and document styles.

- Kind: module
- Paths: `apps/app/src/components`, `apps/app/src/styles`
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

Mount addresses (`packages/contracts/src/address.ts`), document links and thread titles. `i18n.ts` loads the English and Chinese catalogs from `locales/`.

- Kind: module
- Paths: `apps/app/src/lib`, `apps/app/src/locales`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md), [locale catalogs](../../apps/app/src/locales/README.md)

## rich-content

`Markdown` and `DocumentMarkdown`: render text through the markup codec.

Chat messages, the text viewer and the model-request inspector render through it, so they show the same text the same way. A draft under review is painted by the editor's own extensions instead.

- Kind: module
- Paths: `apps/app/src/rich-content`
- Docs: [CONTEXT](../../apps/app/src/rich-content/.context/CONTEXT.md), [AGENTS](../../apps/app/src/rich-content/AGENTS.md)

## test-support

Shared fixtures for app tests, including standalone and collaborating editors.

- Kind: module
- Paths: `apps/app/src/test-support`
- Docs: [app test support](../../apps/app/src/test-support/AGENTS.md)

## conversation

Chat and Agents.

The group of `chat` and `agents`.

- Kind: context
- See: [conversation](app.md#conversation)

## core

The editor core.

The group of the editor session, transport, tree list, uploads and completion.

- Kind: context
- See: [core](app.md#core)
