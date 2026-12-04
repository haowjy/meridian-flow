# Local room copies

Use LocalRoomCopy for a new room kind. The session supplies the copied docs;
it doesn't independently open the store or broadcast channel. Scope separates
tabs with different copy owners under one name. Keep naming centralized in
copy-names.ts and, for document incarnations, editor/local-document-copies.ts.

Release without compaction when the copy is about to be deleted. Ordinary
compaction must not clear another tab's newer log. Replacing a list swaps data
and owner atomically; if another tab already installed that owner, keep its
edits. Reject append from a stale owner in the store transaction itself.
