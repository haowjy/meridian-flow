# Copy while source rooms are behind

Run `./mf seed tools/mf/fixtures/work-with-draft.json`. On a mock stack, choose Copy after holding a source document's outgoing Loro frames and typing. Close the source tab and wait past its 3 s grace, then inject a terminal `history-cutoff` room error. No Copy POST should leave. For a folder Copy, hold edits in one descendant and in a document initially outside the folder, then move the outside document in while Copy waits. Check which held batch the new folder contains; an unopened source in this tab must not wait on another device's edits.

Let Copy commit, then drop its response. Retry the same request: no duplicate copy. Repeat from a draft review with the fork's outgoing frames held; the copy must wait for and contain draft text, not the Live version. Seed a hidden draft at the requested destination name; it must not cause a visible auto-suffix.
