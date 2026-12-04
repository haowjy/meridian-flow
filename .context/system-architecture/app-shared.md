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

- Kind: module
- Paths: `apps/app/src/components`, `apps/app/src/styles`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md)
- Drift: No written dependency rule covers the app's layers, and imports run both ways between them: `client` imports `apps/app/src/features/project` and `apps/app/src/features/chat`, `apps/app/src/core/editor` imports `components` and `client`, and `rich-content` imports `apps/app/src/features/project`.

## hooks

Small shared React hooks.

- Kind: module
- Paths: `apps/app/src/hooks`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md)

## lib

Helpers: utils, i18n and formatting.

- Kind: module
- Paths: `apps/app/src/lib`, `apps/app/src/locales`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md), [locale catalogs](../../apps/app/src/locales/README.md)

## rich-content

`Markdown` and `DocumentMarkdown`: render text through the markup codec.

Chat, the text viewer and the model-request inspector share the renderer. Draft review uses editor extensions.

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

- Kind: context
- See: [conversation](app.md#conversation)

## core

The editor core.

- Kind: context
- See: [core](app.md#core)
