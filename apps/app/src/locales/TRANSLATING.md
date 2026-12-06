# Translating the app into Chinese

A translation pass fills the empty `msgstr` entries in `zh/messages.po`. The
first section is for the person running it; the rest is the brief for the
agent that translates.

## Running a pass

1. On a new branch, run `pnpm --filter @meridian/app i18n:sync` to add the
   strings written since the last pass.
2. Start an agent with this file as its brief. The free DeepSeek model through
   OpenCode costs nothing and translates Chinese well:
   ```bash
   meridian spawn -a subagent -m opencode/deepseek-v4.1-flash-free --bg \
     -p "Follow apps/app/src/locales/TRANSLATING.md and fill every empty msgstr in zh/messages.po."
   ```
   If it stops on a rate limit, start it again: it skips what's already filled.
3. Read what it wrote. A word can be right alone and wrong for the app ("item"
   as 项目, which means project); fix the entry and the glossary together.
4. Build, check the translated screens with 中文 set in Settings → Preferences,
   and merge quickly, before other branches move the source further.

## The app and its reader

Meridian Flow is a writing app for fiction writers producing long web serials,
often 100+ chapters at thousands of words a day. They organize a **Space**
into documents and chapters, and work alongside an AI agent that edits with
them in chat. The writer is a Chinese-speaking novelist, often familiar with
Chinese web-fiction platforms, not a developer.

Translate into Simplified Chinese as used in mainland China. Match the English
copy's tone: plain, short and calm. Buttons are verbs, statuses are short, and
nothing is chatty or apologetic. Use the words a Chinese writing or office app
would use, not a literal word-for-word rendering.

## The glossary comes first

[`zh/glossary.md`](zh/glossary.md) fixes one Chinese term for each product term
and recurring UI word, so the same thing reads the same on every screen. Read it
before translating, and use its terms exactly.

When the glossary is missing, or a term you meet isn't in it, add it before you
translate strings that use it. Take the terms from the
[product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md)
and from how existing translations in `zh/messages.po` already render them.
Keep a product name (Meridian, Meridian Flow), a model or provider name, a file
extension and a keyboard key in English.

## Use the source for context

An English UI string is often ambiguous alone: "Draft", "Open" or "Apply" could
be a noun or a verb, a button or a status. Every entry names the files that use
it on its `#:` line. Before translating, read that code to learn what the string
is (a button label, a heading, an `aria-label`, a toast, a status) and which
strings appear beside it. A `#.` line is a note from the developer; follow it.

Work one feature folder at a time (`src/features/chat/`, then
`src/features/editor/`, and so on, then the rest of `src/`). Translate every
empty entry whose `#:` line points into that folder, save the file, and move
on. Saving after each folder keeps the work if the pass stops: a new pass
skips entries that already have a translation.

## Placeholders must survive exactly

The build compiles every `msgstr` with ICU MessageFormat. Keep every placeholder
from the `msgid`, unchanged and the same number of times; only their order may
move to fit Chinese grammar:

- Variables: `{name}`, `{0}`, `{count}`.
- Tags in `<Trans>`: `<0>`, `</0>`, `<1/>`. Translate the text between them.
- Plurals: in `{0, plural, one {# change} other {# changes}}`, keep `{0, plural,`,
  the braces and `#`, and translate the text inside. Chinese has only the `other`
  form, so one branch is enough: `{0, plural, other {# 处更改}}`.
- `select` works the same way: keep the keywords, translate the branch text.

## Editing the `.po` file

Change only `msgstr` values. Leave `msgid`, `msgctxt`, the `#` comment lines and
the entry order alone. Inside a `msgstr`, escape a double quote as `\"` and keep
`\n` as written. An entry whose `msgid` spans several quoted lines may keep its
`msgstr` on one line.

Leave an entry empty when you can't tell what it means even with the code: it
shows in English, which beats a wrong guess. List those entries in your report.

## Checking the pass

1. Every placeholder in each `msgstr` matches its `msgid`.
2. `pnpm --filter @meridian/app build` passes: a `msgstr` that isn't valid ICU
   fails it with "Failed to compile catalog for locale zh!".
3. Set 中文 in Settings → Preferences and read the screens you translated.

Commit `zh/messages.po` and `zh/glossary.md` together, and nothing else.
