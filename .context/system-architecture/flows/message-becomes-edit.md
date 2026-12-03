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

1. **Send.** [chat](../app-conversation.md#chat) calls the optimistic send helper `features/chat/send-project-chat.ts`, which shows the message at once and keeps it in the send journal in `localStorage` until the server confirms.
2. **Post.** [client](../app.md#client) posts to `routes/api/threads/[threadId]/messages.post.ts` with a `submissionId`, so a retry is the same message.
3. **Admit.** The route checks the thread belongs to the writer, then calls `app.userTurnAdmission.admit` ([runtime](../server-conversation.md#runtime), `admission/user-turn-admission.ts`). A replay of the same `submissionId` returns the first answer.
4. **Save.** In one transaction `admission/writer-turn-producer.ts` saves the writer's turn through [threads](../server-conversation.md#threads) repositories, appends the message to the thread's durable inbox, records the submission's answer and schedules a wake. After the commit, `loop/delivery/delivery-service.ts` calls `runStarter.start(threadId)`, which claims the thread and starts the run's drain; the drain creates the assistant turn. If that call is lost, the recovery scheduler's sweep (`sweepWakes`) finds threads with pending messages and starts them the same way.
5. **Answer.** The route returns `202` with the user turn id and the event cursor. The route does not wait for the wake, and the activity stamp runs separately.
6. **Assemble.** `loop/turn-context-assembly.ts` loads the bound Agent revision and skills from [packages](../server-conversation.md#packages) and is handed the thread's history; the pending notices from `notices` reach it as a notices turn that `loop/inbox-context.ts` builds from the drained inbox. If the selected Agent differs from the active bake, the reservation commits a prompt epoch. Otherwise, changed built-ins or connection pins go into a hidden `tool_updates` turn with the reply reservation. The model still sees the baked declaration array; execution uses the full held surface for that run, including held names with no declaration, and does not run a name just because the bake still declares it. Only notices in the effective prompt epoch project into history. Picking another Agent without sending leaves the active bake intact.
7. **Ask.** `loop/execute-loop.ts` sends the assembled request through `model-call.ts`. It holds the estimated charge against the writer's balance, dispatches to [models](../system.md#models) through the gateway, and commits the reported charge before handing the result back to the loop.
8. **Reply.** The stream yields text and, here, an `edit` tool call. Its paragraph numbers refer to the same stable block ids throughout the response.
9. **Journal.** The request loop persists each block through the threads repositories and emits `OrchestratorEvent`s; threads appends them to the event journal in Postgres and a Postgres notification wakes the thread hub.
10. **Stream.** The hub sends the events to every client subscribed on the thread socket (`routes/api/threads/ws.ts`, `lib/ws-thread-handler.ts`); the client's thread store updates and the transcript redraws.
11. **Resolve.** The tool executor (`runtime/tools/tool-executor.ts`) runs the `edit` handler. The handler is not in runtime: `lib/model-tools/document-tools.ts` binds it, and it resolves the path (`manuscript/chapter-3`) to a tracked document through [context](../server-documents.md#context).
12. **Ask policy.** The handler asks [file-policy](../server-documents.md#file-policy) for an edit grant (`documentGrant`). A refusal from who is acting (`permission_denied`) goes back to the model as the tool result. An existing chat binding can keep an edit in a closed owner’s draft.
13. **Write.** With the grant, it calls `documentSync.modelEdits().write(...)` on [collab](../server-documents.md#collab), inside the command the executor keyed the call by (`modelEdits().run`). The command reads the owner under the project key. An open owner follows the grant’s usual destination (the Space, its editable attachments and the viewer’s Personal Space can hold writes in the same draft; account files stay Live); a closed owner keeps the edit in its draft or Scratch and answers `returned`. A purged owner has no draft, so the command records why it kept no change.
14. **Save.** The command's one transaction in [postgres](../system.md#postgres) holds the room's new snapshot rows, the edit's receipt and the stored tool result. A failure leaves nothing visible, and a retry of the call answers the stored result.
    **14a. Echo.** The numbered `DocumentView` prints the changed paragraphs and neighbors with a shift hint when numbers move. Versioned observation evidence carries two separate facts: the label snapshot maps positions to stable block ids for the next response, and the seen map records full paragraph showings for concurrent-change checks. A sibling result can publish labels for the next response without retargeting the current response's numbered calls.
15. **Push.** After commit, collab publishes the writes to the affected Live or fork room, and every connected tab gets them over `/ws/loro` ([core-transport](../app-core.md#core-transport)). The batch's commits name the turn, so the editor flashes the text it wrote in the agent colour (`extensions/agent-edit-flash.ts`).
16. **Caret.** Collab hands where the write ended to `lib/agent-presence.ts`, which publishes the chat's agent as a peer in the room's presence (`lib/loro-presence.ts`); `peer-carets.ts` draws it with the Agent's name. It stays while the run is awake and for 5 minutes after the run settles ([the machine](../../../apps/server/server/lib/.context/state-machines.md#an-agents-caret)).

State machines on this path: [an agent's caret](../../../apps/server/server/lib/.context/state-machines.md#an-agents-caret), [runtime](../../../apps/server/server/domains/runtime/.context/state-machines.md), [threads](../../../apps/server/server/domains/threads/.context/state-machines.md), [chat submissions](../../../apps/app/src/client/chat-submissions/.context/state-machines.md), [chat](../../../apps/app/src/features/chat/.context/state-machines.md).
