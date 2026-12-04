# Close a document with edits still offline

Run `./mf seed tools/mf/fixtures/editor-geometry.json`. Confirm a first edit reached `./mf doc read`, then go offline and type a second word. Close the document (neither main, side nor kept), wait 10 s to outlast the 3 s grace and reconnect without reopening it. Within 15 s, the word must be visible through `./mf doc read`. Repeat with `./mf doc rm <uri>` before reconnect: settled removal releases the hold.
