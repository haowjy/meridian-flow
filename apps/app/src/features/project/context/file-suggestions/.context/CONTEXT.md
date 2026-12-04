# File suggestions

## Start here

- [keyboard surface](../FileSuggestionList.tsx)
- [ranking](../file-suggestions.ts)
- [search lifecycle](../use-file-suggestions.ts)

Browse order comes from replay, independent of tree expansion. Rank only
when searching and match the typed name as well as its stored spelling:
typing 1/2 must find 1∕2.

## Keyboard model

Use the shared Picker, including header stops. The host owns the popover
and input; route Escape to the host's close and give its input focus handles
for entering the list in either direction.
