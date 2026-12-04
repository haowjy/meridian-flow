# @meridian/prosemirror-schema

## Start here

- [schema fence](src/collab-schema-version.ts)
- [block identity](src/block-id.ts)
- [nesting attributes](src/nesting.ts)
- [empty document](src/empty-document.ts)

The shared ProseMirror structural contract for the TipTap/Loro editor and server
collab code. DOM and editor runtime behavior live outside it.

- The app builds its TipTap schema separately: a node, mark or attr change here is also
  a change there ([core/editor](../../apps/app/src/core/editor/AGENTS.md)).

Compatibility seams: [`.context/CONTEXT.md`](.context/CONTEXT.md).

## Schema version bump policy

`src/schema-shape.test.ts` checks each transition in `src/schema-shape.history.json`
against this table and rejects edits to recorded entries `main` already has. An
integration branch may rewrite entries it added before it reaches `main`: they never shipped.
It cannot judge the two rows that need review:

| Change | Version class |
|---|---|
| Surface identical | No bump required; patch allowed |
| New node or mark, or new attribute with a default, unless it changes stored content meaning below | Minor `x.(y+1).0` |
| Content expression or attribute default changed | Next minor or next major; review confirms the minor path only loosens the schema |
| Node, mark or attribute removed or renamed, or the stored Loro shape changed | Major `(x+1).0.0` |
| Existing stored content is reinterpreted (for example, a stored link target replaces path-based identity) | Major |

A major needs a human call and a migration or reset plan, recorded in the entry's
`compatibilityNote`.
