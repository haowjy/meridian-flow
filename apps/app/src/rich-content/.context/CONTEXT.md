# rich-content — rendering pipeline

## Parsing and streaming

Each assistant text block's permanent render key is its stream identity. The
worker sends content keys for every block but JSON only for blocks the stream
hasn't received, and an open fence travels as a top-level block plus descendant
path so identical and nested code blocks stay distinct.

The main thread ignores stale sequence and generation results and keeps the last
completed render while a newer parse runs. Settlement reuses equal worker nodes
by position, so mounted code and diagram components don't remount.

## Writer occurrences

Only an exact authored range grants reference identity (skills inside one mapped
text run outside code); never re-decode Markdown to rebuild offsets, and keep
source maps out of the streaming path. Invalid, rewritten, cross-run or
mismatched ranges stay ordinary Markdown. Keep the authored spelling separate from
the live label and destination so renames and moves don't invalidate occurrences.

## Inline code paths

An explicit file or folder address in inline code becomes a transcript reference
only when it resolves. Plain tool paths such as `manuscript/Chapter 1.md` become
rooted hrefs before resolution; bare names and unresolved paths stay code.
A Markdown link owns its entire label: code in the label stays code, even if
it names a resolvable address.

## Shared Editor pieces

The walker handles the Markdown codec's nodes, not MDX figure or JSX editing
views. Don't render clipboard HTML with it; copy needs its own
sanitizer ([`features/chat/assistant-turn-copy.ts`](../../features/chat/assistant-turn-copy.ts)).
