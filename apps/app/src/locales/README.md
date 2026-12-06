# `src/locales/` — Lingui i18n

The app uses [LinguiJS](https://lingui.dev) v6. English (`en`) is the source
language; Chinese (`zh`) is the one translated locale.

```
src/locales/
├── README.md
├── TRANSLATING.md   ← guide for a translation pass
└── zh/
    ├── messages.po   ← Chinese translations, written only by a translation pass
    └── glossary.md   ← one Chinese term per product term
```

English has no catalog. The macros keep each string's English text in the
bundle (`descriptorFields: "message"` in `dev/vite-plugins.ts`), so English
renders straight from the source, and any string without a Chinese translation
renders in English too.

There are no compiled catalogs in git. `src/lib/i18n.ts` imports
`zh/messages.po`, and `@lingui/vite-plugin` compiles it during dev, build and
Vitest. A message in the `.po` with an empty `msgstr` compiles to its English
`msgid`; a message added since the last translation pass isn't in the catalog
and falls back to the English in its descriptor. Neither shows a message id.

## Writing strings in a feature branch

Write every user-facing string inline through a Lingui macro and touch nothing
under `src/locales/`:

```tsx
import { msg, plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

<h1><Trans>Account details</Trans></h1>;
<button aria-label={t`Send message`}>…</button>;
const greeting = msg`Welcome back`; // for i18n._() outside a component
const summary = plural(count, { one: "Ran # tool", other: "Ran # tools" });
```

Let Lingui generate every id: never pass `id` to a macro or call
`i18n._("some.id", values, { message })`. Chinese has no English text for a
hand-written id, so until it's translated, Chinese readers see `some.id`.
`t`, `plural` and `<Trans>` return translated text: use it as is, never pass it
to `i18n._()`, which takes the descriptor `msg` makes.

Don't run `lingui extract` in a feature branch. Every branch that rewrites
`zh/messages.po` conflicts with every other branch that does; new strings show
in English until the next translation pass.

## The translation pass

Translations land in their own change, on a branch made for it:

1. `pnpm --filter @meridian/app i18n:sync` adds the source's new strings to
   `zh/messages.po` with empty `msgstr` and marks removed ones obsolete (`#~`).
2. Fill in the `msgstr` values following [TRANSLATING.md](TRANSLATING.md): an
   agent can run the whole pass from it, with the glossary in `zh/glossary.md`.
3. Build the app (`pnpm --filter @meridian/app build`): a message that doesn't
   compile, such as broken ICU syntax, fails the build.
4. Commit `zh/messages.po` and `zh/glossary.md` alone and merge them quickly, before other branches
   move the source further.

## Adding a locale

1. Add its code to `locales` in `lingui.config.ts` and run `i18n:sync` to
   create `src/locales/<code>/messages.po`; translate it.
2. Add the code to `ACCOUNT_LANGUAGES` in
   `packages/contracts/src/preferences/index.ts`, then its catalog and display
   name to `CATALOGS` and `LOCALE_LABELS` in `src/lib/i18n.ts`. Typecheck fails
   until both maps cover every account language:
   ```ts
   import { messages as deMessages } from "@/locales/de/messages.po";
   const CATALOGS = { en: {}, zh: zhMessages, de: deMessages };
   const LOCALE_LABELS = { en: "English", zh: "中文", de: "Deutsch" };
   ```

## Locale resolution

`src/lib/i18n.ts` resolves the first browser locale from `?locale=`, the
account-stamped first-paint cache, browser language and finally English. Server
rendering begins in English. `AccountSettingsProvider` reconciles the account's
language after load; a valid query locale is an initial browser-only override.
An explicit language choice takes over for the current account session.
Language changes belong to the shared account settings owner, not independent
localStorage writes. Supported values come from `@meridian/contracts/preferences`.

## Dates and numbers

Format with `Intl.*` keyed off the active Lingui locale:

```ts
import { i18n } from "@/lib/i18n";

new Intl.DateTimeFormat(i18n.locale, { month: "short", day: "numeric" }).format(d);
```
