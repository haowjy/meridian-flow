# Copy under concurrent source changes

Use a single owned stack and bootstrap the default project before starting parallel `./mf` calls. Seed a rich nested folder with child links, fifty documents, a hidden draft occupant, and an edited fork. Compare copying the fork versus the live source, with an older content stamp and a held source write; a finished copy must not silently omit held text.

Inject failure on the last child and check that a rejected folder copy leaves no partial root. Replay the same request after a committed copy and compare IDs. For placement, seed `P1 P2 P3` and copy two roots after `P1`: check they remain in source order even if a destination child is later moved. Try an archived Work and a second owner's Space without granting access.
