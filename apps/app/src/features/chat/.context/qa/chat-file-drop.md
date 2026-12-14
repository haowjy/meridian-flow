# Native file drops on chat

Run `./mf seed tools/mf/fixtures/chat-timing.json`. Headless Chromium cannot start an OS drag, and a synthetic `DragEvent` carries no
real files or folders. Send a native one over CDP instead: connect to the page
target (`agent-browser get cdp-url`, then the target's `webSocketDebuggerUrl`)
and call `Input.dispatchDragEvent` with `type` `dragEnter`, `dragOver` and `drop`
and `data: { items: [], files: ["/abs/path", …], dragOperationsMask: 1 }`. A
folder path arrives as a directory entry. `dragCancel` does not deliver
`dragleave`; end a hover by moving over a surface outside the chat.

Drop a real folder with a file and a separate file with an unsupported name beside a good file. Failures stay on their own chips. Drop two files offline, reconnect and retry only one; the other should remain failed. Hold over the transcript or new-chat pane, then move to the tree: the full-pane drop overlay must go away without stealing the tree's drop.
