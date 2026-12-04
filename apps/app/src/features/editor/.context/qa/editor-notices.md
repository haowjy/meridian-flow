# Seed a schema fence without changing a document

In a local, uncommitted wrapper around `ActiveSessionEditorView` in [SessionEditor.tsx](../../SessionEditor.tsx), inject a `client-superseded` `snapshot.schemaFence` before editability is derived. Check read-only and the Refresh line in main, side and a 390 px phone; clear the fixture and verify there's no empty bar.
