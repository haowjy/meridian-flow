# Meridian Flow repo — architecture

Cross-cutting design lives in the [KB](https://github.com/haowjy/meridian-flow-docs/tree/main/kb).
Server composition and transport: [apps/server](../apps/server/.context/CONTEXT.md).
Every state machine, with its diagram: [state-machines](state-machines/index.md).
The product's words, for a reader new to it: [glossary](glossary.md).
The running system, the code's boxes (with the import rules), and the writer journeys:
[architecture map](system-architecture/README.md).

- **Domains are acyclic and reach each other only through `index.ts`.** Threads reference
  project and Work ownership, never the reverse; `tree` (the project tree's list store and
  readers) sits below `file-policy`, `collab` and `context`. `pnpm check:domains` fails on a
  cycle or a deep import ([dependencies](system-architecture/dependencies.md)).
  `apps/server/server/lib/` is the composition root and may wire every domain;
  a domain value import of `lib/` is a regression: remove the import.
- **Ports.** JSON-natural shared DTOs live in `@meridian/contracts`; behavioral
  ports live in the domain that owns them. Provider-specific types stay inside
  adapters.
- **"Harness" is a concept, not a package:** the runtime, threads, packages,
  projects, context and collab domains together.
