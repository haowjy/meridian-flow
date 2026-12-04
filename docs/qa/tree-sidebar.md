# Tree convergence across tabs

Open the project in two tabs and seed a document, a folder with an open descendant, and a blank document. Bind an editor link to the descendant before moving it; a raw Markdown path seeded by the CLI is not a bound editor link.

Take tab A offline. Rename, move and remove entries there; edit a conflicting entry from B. Reload A before reconnecting. Both tabs and a fresh profile must agree after delivery; a folder delete lands once even with an open descendant.

In a No Work chat, mock a write to `.meridian/scratch/zz-probe-note.md` and fork it. Trash the source chat and restore it; the fork's note stays in the same Scratch lineage, including in a fresh profile.
