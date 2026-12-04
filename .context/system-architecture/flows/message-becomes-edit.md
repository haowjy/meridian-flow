# A message becomes an edit

The writer sends "tighten chapter 3" in chat and the model edits the chapter. The message travels
over HTTP, the run streams its reply over the thread socket, and the model's edit reaches the browser
over the Loro socket. The numbers below are the steps in the list under the picture.

```mermaid
sequenceDiagram
  participant chat
  participant client
  participant server-routes as routes
  participant runtime
  participant threads
  participant packages
  participant models
  participant context
  participant file-policy
  participant collab
  participant postgres
  participant core-transport
  chat->>client: 1. send the message
  client->>server-routes: 2. POST /api/threads/:id/messages
  server-routes->>runtime: 3. admit the message
  runtime->>threads: 4. save the writer's turn, queue it for the run
  Note over server-routes,runtime: After commit, the response and the wake run independently.
  server-routes-->>client: 5. 202 accepted
  runtime->>packages: 6. load the Agent and its skills
  alt Selected Agent differs
    runtime->>threads: 6a. save a prompt epoch with the reply reservation
  else Held tools or connections changed
    runtime->>threads: 6b. reserve tool_updates with the reply and keep the baked declarations
  end
  Note over runtime,models: The request freezes the paragraph labels its tool calls can use.
  runtime->>models: 7. stream the request
  models-->>runtime: 8. text and an edit tool call
  runtime->>threads: 9. save blocks, journal the events
  threads-->>client: 10. events over the thread socket
  runtime->>context: 11. edit tool: resolve the path
  runtime->>file-policy: 12. may this chat edit it?
  runtime->>collab: 13. under the project key, check the owner and write under the grant
  collab->>postgres: 14. save the room's rows, the receipt and the result
  collab-->>runtime: 14a. compact numbered echo and evidence for the next request
  collab-->>core-transport: 15. push to open rooms
  collab-->>core-transport: 16. the agent's caret, over presence
```

1. Show the send immediately; retain it in the browser journal until confirmed.
2. Replay the same submission ID.
3. [Admission](../server-conversation.md#runtime) returns the original answer on replay.
4. Commit the inbox and admission answer before waking the run. A sweep can replace a lost wake.
5. The route answers without waiting for the run.
6. A sent Agent change can start a prompt epoch; tentative selection cannot. Otherwise keep baked declarations and dispatch from the current tool surface.
7. Hold estimated cost before calling [the model](../system.md#models); settle usage before returning to the loop.
8. Paragraph labels stay fixed throughout the response, even if another call moves their blocks.
9. The Postgres wakeup is not the thread event; the journal is authoritative.
10. Subscribers catch up from the journal before receiving live frames.
11. Runtime dispatches the call; server composition owns the document tool binding.
12. [File policy](../server-documents.md#file-policy) checks actor access. An existing binding may keep a write in a closed owner’s draft.
13. Read owner lifecycle under the project key. Closed owners keep edits in draft or Scratch; purged owners have nowhere to keep them.
14. Commit room batch, receipt and stored result in one transaction. The echo records the next label snapshot separately from full showings; neither retargets siblings.
15. Publish Live or fork batches only after commit. The turn attribution lets the browser highlight agent text.
16. Publish the ephemeral caret separately from the edit receipt.

State machines on this path: [an agent's caret](../../../apps/server/server/lib/.context/state-machines.md#an-agents-caret), [runtime](../../../apps/server/server/domains/runtime/.context/state-machines.md), [threads](../../../apps/server/server/domains/threads/.context/state-machines.md), [chat submissions](../../../apps/app/src/client/chat-submissions/.context/state-machines.md), [chat](../../../apps/app/src/features/chat/.context/state-machines.md).
