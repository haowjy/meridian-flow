# context/file-suggestions — client-side file finding

## Start here

- [keyboard surface](FileSuggestionList.tsx)
- [ranking](file-suggestions.ts)
- [search lifecycle](use-file-suggestions.ts)

Lists and ranks locally over the replay of the project's tree list (`useProjectTreeViews`). Don't add a
server-search path or suggestion-specific cache. Hosts compose this
contract rather than forking matching or query orchestration.

Keyboard model and contract: [`.context/CONTEXT.md`](.context/CONTEXT.md).
