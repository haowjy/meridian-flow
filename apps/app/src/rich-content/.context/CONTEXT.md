# rich-content — rendering pipeline

## Start here

- [rich rendering](../Markdown.tsx)
- [incremental parsing](../markdown-parse-session.ts)
- [worker boundary](../markdown-stream-service.ts)
- [writer references](../reference-occurrences.ts)

## Parsing and streaming

Each assistant text block uses its permanent render key as the stream identity. The
worker coalesces queued updates per stream and sends content keys for every block, but
JSON only for blocks that stream hasn't received. An open fence always travels as a
top-level block plus descendant path, so identical and nested code blocks stay distinct.

The main thread ignores stale sequence and generation results, keeps the last completed
render while a newer parse runs, and releases worker state when the text block settles
or unmounts. Settlement reuses equal worker nodes by position, preserving mounted code
and diagram components. Chat mounts prewarm the module worker before a reply starts.

## Writer occurrences

Exact complete link ranges grant reference identity; skills have to fit entirely inside
one mapped text run outside code. The codec maps an authorized source subrange to
displayed text offsets, and the app doesn't decode Markdown to reconstruct them.
Invalid, rewritten, cross-run or mismatched ranges stay ordinary Markdown. No source map
enters the worker streaming path.

The exact authored range grants identity; the replay supplies current availability
and location by kind and ID. A rename or move doesn't invalidate the occurrence.
Keep the authored spelling separate from the live label and destination.

## Inline code paths

An explicit file or folder address in inline code becomes a transcript reference
only when it resolves. Plain tool paths such as `manuscript/Chapter 1` become
rooted hrefs before resolution; bare names and unresolved paths stay code.
A Markdown link owns its entire label: code in the label stays code, even if
it names a resolvable address.

## Shared Editor pieces

The walker handles the Markdown codec's nodes, not MDX figure or JSX editing views.
Copy-as-HTML keeps its separate sanitized clipboard pipeline in
[`features/chat/assistant-turn-copy.ts`](../../features/chat/assistant-turn-copy.ts).
