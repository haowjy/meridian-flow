# rich-content — rendering pipeline

## Parsing and streaming

A stream's identity must be the block's permanent render key, keeping the last
completed render while parsing and reusing equal nodes across settlement so code
and diagram components never remount.

## Writer occurrences

Only an exact authored range grants reference identity (skills inside one mapped
text run outside code); never re-decode Markdown to rebuild offsets, and keep
source maps out of the streaming path. Keep the authored spelling separate from
the live label and destination so renames and moves don't invalidate occurrences.

## Inline code paths

An explicit file or folder address in inline code becomes a transcript reference
only when it resolves. Plain tool paths such as `manuscript/Chapter 1` become
rooted hrefs before resolution; bare names and unresolved paths stay code.
A Markdown link owns its entire label: code in the label stays code, even if
it names a resolvable address.

## Shared Editor pieces

Don't render clipboard HTML with the transcript walker; copy needs its own
sanitizer ([`features/chat/assistant-turn-copy.ts`](../../features/chat/assistant-turn-copy.ts)).
