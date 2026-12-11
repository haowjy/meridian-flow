# Toolbar contracts

Terms: [Flow glossary](../../../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [toolbar surface](../DocumentToolbar.tsx)
- [command catalog](../toolbar-commands.ts)
- [action feedback](../ToolbarButton.tsx)

Keep a stable control order so hiding unavailable controls never shifts
neighbors under the pointer. A refused control greys with its reason while
remaining focusable and hoverable; native disabled would hide the tooltip.
Active state is still meaningful in read-only mode. Return focus to the
editor after a menu, so the next Space types instead of reactivating the
trigger.

Block conversion uses the deepest owner first: the diagram inside a table
isn't a table-cell refusal. If the document owns the context, check every
selection range, including cells outside from..to. Use the pure resolver for
command-time checks; a code-schema document may not mount chrome. A rendered
diagram never converts out of its fence; a plain fence can reverse its type.
Marks ask whether any selected content can take them, rather than applying
the whole-block refusal rule. Table cell prose takes marks even when its type
is protected. Use the same fences in the toolbar, context menu and slash lane.
