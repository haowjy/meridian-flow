# Frontend performance traps

## Start here

- [stable pane layout](../src/features/project/DesktopProject.tsx)
- [editor mount](../src/features/editor/SessionEditor.tsx)
- [turn rendering](../src/features/chat/AssistantTurn.tsx)
- [streaming prose](../src/features/chat/StreamingText.tsx)

## Long-lived layouts

`shouldReload: () => true` refetches the layout loader on every navigation,
including search-param changes, and turns `staleTime` into dead config.

Clock-driven seed values (`now` for relative-time labels) come from a local timer
in the provider, not route-loader refetches. The loader may seed the initial
value for SSR.

## Editor and Loro loading

`EditorView`, `DefinitionEditorView`, `TrashedDocument`, and chat lowlight grammars
load lazily on demand, and `loro-crdt` loads as a real `.wasm` asset via `loro-crdt/web`
streaming instantiation (`src/core/transport/loro-crdt-browser.ts`) only when a document session or
tree list room opens. On the SSR server, Nitro keeps `loro-crdt*` external via `traceDeps`
(`vite.config.ts`) so Node loads `loro-crdt/nodejs` alongside its wasm-bindgen `snippets/` and
`.wasm` files from `.output/server/node_modules/loro-crdt`. Keep `/` (`AccountLifetime`) and chat-only views free of static imports to
`loro-crdt`, `@meridian/document-model` (use `@meridian/document-model/envelope` for pure envelope
coding), `lowlight/lib/common`, or `src/core/editor/links/editor.ts`.

## Streaming chat

Chapter-length streaming is O(n) per token if the whole answer re-parses and the
transcript re-lays out on every chunk.

- Never publish one store update per streamed token, and never let another event
  overtake buffered text.
- Auto-follow pins from cached heights, not a layout read per revision.

## Review benchmarks

Only the probe's browser init script sets `window.__flowBench`. Under that flag Review
Changes marks the update path (`review:paragraph`, `review:incremental` or `review:rebuild`).
Keep those marks gated: the performance timeline lives as long as the writer's tab.
