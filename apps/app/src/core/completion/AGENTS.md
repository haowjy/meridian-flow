# core/completion — headless suggestion and reference policy

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [browse references](reference-browser.ts)
- [reference rules](reference-policy.ts)
- [suggestion lifecycle](suggestion-driver.ts)
- [keyboard selection](suggestion-menu-store.ts)

The generation-fenced menu store and the hierarchical reference browser over the
sources' trees ([one predictive browser][at-references]). Hosts provide trigger
envelopes, geometry, insertion and rendering.

- Keep this package independent of [`editor/`](../editor), [`features/`](../../features) and rendering libraries.
  No ProseMirror, DOM, React or writer-facing copy crosses this boundary.
- Read callbacks live: `start`, `update`, `exit`, row choice, dismissal, segment
  completion, terminal selection and `anchorRect` aren't copied into a second
  controller.
- One title-matching rule. A second ranking implementation makes two menus
  disagree about one query, and one of them disagrees with the resolver.
- One visibility rule: the browser lists what writer search finds (`searchableProsePath`),
  so dot folders stay out and notes in `.context` stay in, and Unfiled (`.meridian/unfiled`)
  is listed as a folder row whose display label comes from the host. A picker-only filter would
  let `@` and search disagree about what a writer can reach. Browsing a folder lists its
  `.context` notes with it.
- The typed text is the browser's only location: opening a folder or source writes its writer
  path (`action.writerPath`, using host-supplied container labels and never internal `.meridian/`
  paths) into the host text, Back writes the parent container's writer path from the tree, and
  Escape always closes. Choosing a file or folder still inserts its canonical reference. Hosts
  differ only in whether they keep a leading trigger (`@`).
- Ranking leads each tier with recently opened documents (the account recents store), so an
  empty `@` opens on what the writer was just working in, and breaks remaining ties by shallower
  path before tree order.
- Anything only one surface renders goes in `TMeta` or the host's own state, not
  the shared snapshot.
- Terminal rows already contain an `AuthoritativeReference`. Contextual Work
  syntax isn't reconstructed into stable identity here.

Callback and container-matching details: [`.context/CONTEXT.md`](.context/CONTEXT.md).

[at-references]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/editor/references.md
