# Native file drops on chat

Headless Chromium cannot start an OS drag, and a synthetic `DragEvent` carries no
real files or folders. Send a native one over CDP instead: connect to the page
target (`agent-browser get cdp-url`, then the target's `webSocketDebuggerUrl`<!-- context-ref: ignore -->)
and call `Input.dispatchDragEvent` with `type` `dragEnter`<!-- context-ref: ignore -->, `dragOver`<!-- context-ref: ignore --> and `drop`
and `data: { items: [], files: ["/abs/path", …], dragOperationsMask: 1 }`. A
folder path arrives as a directory entry. `dragCancel`<!-- context-ref: ignore --> does not deliver
`dragleave`; end a hover by moving over a surface outside the chat.

Drop a real folder with a file and a separate file with an unsupported name beside a good file. Failures stay on their own chips. Drop two files offline, reconnect and retry only one; the other should remain failed. Hold over the transcript, then move to the tree: the composer highlight must go away without stealing the tree's drop.
