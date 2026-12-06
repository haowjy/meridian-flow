# Translations

The app's copy is written in English in the code, through [Lingui](https://lingui.dev)
macros. Chinese lives in `zh/messages.po`, which only a translation pass
writes. A string with no Chinese translation yet shows in English.

## Writing strings

Write every user-facing string inline through a macro, and touch nothing under
`src/locales/`:

```tsx
import { msg, plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

<h1><Trans>Account details</Trans></h1>;
<button aria-label={t`Send message`}>…</button>;
const greeting = msg`Welcome back`; // for i18n._() outside a component
const summary = plural(count, { one: "Ran # tool", other: "Ran # tools" });
```

- Let Lingui generate every id. A hand-written id has no English to fall back
  on, so Chinese readers would see the id itself.
- `t`, `plural` and `<Trans>` already return translated text; never pass it to
  `i18n._()`, which takes the descriptor `msg` makes.
- Don't run `lingui extract` (`i18n:sync`) in a feature branch: every branch
  that rewrites `zh/messages.po` conflicts with every other one.

## Translating

New strings get their Chinese in a translation pass, on its own branch. How to
run one is in [TRANSLATING.md](TRANSLATING.md); the terms it uses are in
[`zh/glossary.md`](zh/glossary.md).

## Adding a language

1. Add its code to `locales` in `lingui.config.ts`, run
   `pnpm --filter @meridian/app i18n:sync` to create its `messages.po`, and
   translate it.
2. Add the code to `ACCOUNT_LANGUAGES` in
   `packages/contracts/src/preferences/index.ts`, and its catalog and display
   name to `CATALOGS` and `LOCALE_LABELS` in `src/lib/i18n.ts`. Typecheck fails
   until every account language has both.
