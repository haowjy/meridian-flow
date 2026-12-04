# Meridian Flow repo — architecture

Terms: [Flow glossary](glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [domain edges](../tools/ci/check-domain-imports.mjs)
- [composition root](../apps/server/server/lib/compose.ts)
- [domain port boundary](../apps/server/server/domains/file-policy/ports/file-facts.ts)

Cross-cutting design lives in the [KB](https://github.com/haowjy/meridian-flow-docs/tree/main/kb).
Server composition and transport: [apps/server](../apps/server/.context/CONTEXT.md).
Every state machine, with its diagram: [state-machines](state-machines/index.md).
The running system, the code's boxes (with the import rules), and the writer journeys:
[architecture map](system-architecture/README.md).

- **Domains under [`apps/server/server/domains/`](../apps/server/server/domains/) are acyclic.**
  Each exposes its public API through its own index module. Threads may depend on Projects
  for Space and Work ownership, never the reverse; File Policy, Collab and Context may
  depend on Tree, the list store and readers. `pnpm check:domains` fails on cycles and
  deep imports ([dependencies](system-architecture/dependencies.md)).
  [`apps/server/server/lib/`](../apps/server/server/lib/) may wire every domain;
  domains must not value-import it.
- **Ports.** JSON-natural shared DTOs live in `@meridian/contracts`; behavioral
  ports live in the domain that owns them. Provider-specific types stay inside
  adapters.
