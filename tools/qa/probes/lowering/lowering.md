# Lowering real AI rewrites

Run when [word lowering](../../../../packages/agent-edit/src/resolver/lower-block.ts)
or [applying text ops](../../../../packages/document-model/src/apply-ops.ts)
changes. No database, dev stack or model call is needed.

```sh
pnpm test:probes lowering
pnpm test:probes lowering -- --examples
```

The named cases assert what the write leaves in the room: Markdown comment links
carry onto rewritten words unless the write supplies a link there; ordinary
hyperlinks do not carry. They also cover legacy comment marks on adjacent
replacements (including CJK), a merged space, a grown word, a kept word and a
deleted word, and bold and italic through format additions, removals
and text replacement. The concurrent typing case checks that a letter typed
inside a grown word survives the rewrite.

The corpus holds 60 saved `deepseek-flash` rewrites of 30 public-domain novel
paragraphs after a writer inserted a phrase or retyped a word. It lowers each
rewrite from the model's view, applies the ops to a copy and merges the update
into the writer's room. Both typing patterns run: the writer typed the space
before the new word or the space after it. The counts describe the corpus; they
aren't pass thresholds. Use `--examples` to inspect individual mismatches.

| Column | What it measures |
|---|---|
| Ctrl+Z breaks AI words, AI words broken | Cases and words damaged beyond taking back the writer's edit where the AI kept it. |
| As asked, no-op | Undo matched that target, or did not change the AI's text. |
| Kept-word comments right | Comments that still cover exactly the kept word. |
| Changed-word comments whole/fragment/lost | Whether comments cover whole words in the replacement, not just fragments. The probe's whitespace alignment can count a deleted word as replaced; losing its comment is correct. |
| Concurrent in place/glued/displaced | A word typed after the model's read stays beside its neighbor, glues to it, or moves elsewhere. |
| Typed in a grown word, in place | A concurrent letter inside a word the AI grew stays inside that word. |
| Review off | Review highlights differ from the AI's changes plus the writer's word. |
| Ops | Mean number of Loro ops in the write. |

Repeated words can pair with a different occurrence than the corpus expects.
In Undo cases where the AI deleted a retyped word, Ctrl+Z can restore the older
word between two surviving words that share only one space.
