# Composer document model

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [shared editor core](useComposerEditor.tsx)
- [chat composer shell](Composer.tsx)
- [durable message shape](../../../client/chat-submissions/composer-document.ts)
- [composer copy](placeholders.ts)
- [pane drop](../use-chat-pane-drop.ts)

Authored text, reference and skill atoms, and pending or failed uploads. This
is the authoring boundary; admission and server authority live outside it. The
model itself is [`client/chat-submissions/composer-document.ts`](../../../client/chat-submissions/composer-document.ts), beside the
submission journal that persists it.

- `useComposerEditor` is shared with comment boxes, which store Markdown: it holds no chat
  policy. Uploads, skills and commands stay in the chat shell.
- A reference is a standard Markdown link to a canonical URI. Rich HTML on the
  clipboard keeps identity but is untrusted: admission, not clipboard metadata,
  authorizes access.
- References use the shared `reference` atom (`MeridianReference`, extended with
  non-rendered `imageCapable` and `uploadIntakeId`) and `LinkSurfaceExtension` /
  `LinkSurfaces` so selection, drag, smart spacing, click, right-click menu, and
  copy-paste match document editors. Only serialization (`serializeMessageDoc`) maps
  the pill to `MessageReference`.
- Only registered command atoms execute; typed `/slug` prose never activates a
  skill. `compact`, `handoff` and `clear` are reserved slugs.
- Usage waiting comes from the chat's `RunState`, never a client balance guess.
- Hosts own session persistence through `initialDraft` and `onDraftChange`. A write from outside the editor (a hand-back, Edit, an Undo of a move) arrives as `externalChange`: each new `seq` is applied into the live editor, never by remounting it.

Reference spelling, commands, draft restore:
[`.context/CONTEXT.md`](.context/CONTEXT.md).
