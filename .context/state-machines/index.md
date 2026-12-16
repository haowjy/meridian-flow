# State machines

Each page sits beside its transition owner. Change the diagram and code in
the same commit. See the [glossary](../glossary.md) for product words.

## Patterns

Four shapes recur. Each page draws the shape, gives its rules and lists the machines that
have it:

- [A command that may have landed](command-that-may-have-landed.md): an optimistic action whose
  request can go unanswered.
- [A job worked under a lease](job-under-a-lease.md): durable work that one process at a time
  may do, and that survives the process dying.
- [A connection that replays](connection-that-replays.md): an ordered stream over a connection
  that drops.
- [Load status](load-status.md): fetched once, then shown.

## Server

| Machine | State of | Page |
|---|---|---|
| Turn status | One turn | [runtime](../../apps/server/server/domains/runtime/.context/state-machines.md) |
| Run lease and phase | Whether a thread has a live run, and what it is doing | [runtime](../../apps/server/server/domains/runtime/.context/state-machines.md) |
| Agent loop step | One run's generate, settle and tool cycle on `@meridian-flow/runtime/loop` | [runtime](../../apps/server/server/domains/runtime/.context/state-machines.md#agent-loop-step) |
| Runner session | Whether a branch starts fresh, resumes its runner session, or must project history | [runtime](../../apps/server/server/domains/runtime/.context/state-machines.md#runner-session) |
| Model-call hold | One model request waiting, holding credits or settling usage | [runtime](../../apps/server/server/domains/runtime/.context/state-machines.md#model-call-hold) |
| Roleplay turn | One player request to append a turn to a Play Session | [outputs](../../apps/server/server/domains/outputs/.context/state-machines.md) |
| Ask | One set of questions from the model to the writer | [runtime](../../apps/server/server/domains/runtime/.context/state-machines.md) |
| User-turn admission | One writer submission, admitted exactly once | [runtime](../../apps/server/server/domains/runtime/.context/state-machines.md) |
| Media inclusion | Whether one picture or tool-result media part is in the model request | [runtime](../../apps/server/server/domains/runtime/.context/state-machines.md) |
| Spawn status | What became of one subagent, as its parent sees it | [runtime](../../apps/server/server/domains/runtime/.context/state-machines.md) |
| Compaction wrap-up | Whether a chat generates normally, wraps up before compaction, or compacts | [runtime](../../apps/server/server/domains/runtime/.context/state-machines.md#compaction-wrap-up) |
| Connection status | Whether a writer's MCP connection works | [mcp](../../apps/server/server/domains/mcp/.context/state-machines.md) |
| Connection tool pin | Whether the current address still needs a listing, has a pin, or has no pin | [mcp](../../apps/server/server/domains/mcp/.context/state-machines.md#tool-selection-and-pin) |
| Provider credential status | Last known acceptance state of a writer's saved API key, version-pinned | [providers](../../apps/server/server/domains/providers/.context/state-machines.md) |
| Thread trash | Whether a chat is in the Trash | [threads](../../apps/server/server/domains/threads/.context/state-machines.md) |
| Lineage draft | Whether a No Work draft and Scratch are live or frozen | [threads](../../apps/server/server/domains/threads/.context/state-machines.md#lineage-draft) |
| Work archive, Work delete | Whether a Work is available | [projects](../../apps/server/server/domains/projects/.context/state-machines.md) |
| Stripe refund | The furthest status the ledger has seen for one refund | [billing](../../apps/server/server/domains/billing/.context/state-machines.md) |
| Import, import entry | An import job and each file in it | [import](../../apps/server/server/domains/import/.context/state-machines.md) |
| Upload intake | One uploaded file, from a reserved address to a file in the project | [context/uploads](../../apps/server/server/domains/context/uploads/.context/state-machines.md) |
| Document content | Whether a document is shown, in Trash, in no view, or its content released | [context](../../apps/server/server/domains/context/.context/state-machines.md) |
| Thread subscription, server half | One subscription on one WebSocket peer | [lib](../../apps/server/server/lib/.context/state-machines.md) |
| A joined `/ws/loro` room | One room a socket joined (a document's Live or fork, or a tree list) | [lib](../../apps/server/server/lib/.context/state-machines.md) |
| Document label snapshot | What paragraph numbers a model response can use, and when results replace them | [runtime](../../apps/server/server/domains/runtime/.context/state-machines.md#document-label-snapshot) |
| An agent's caret | One chat's agent shown as a peer where it last wrote | [lib](../../apps/server/server/lib/.context/state-machines.md) |
| Mini-bash call | One `bash` tool call from staging in `FlowDocumentFs` through ordered flush and delete holdback | [lib/model-tools](../../apps/server/server/lib/model-tools/.context/state-machines.md#mini-bash-call) |
| Sandbox-bash call | One `bash` tool call on a persistent sandbox, from pull through manifest-based diff, unified flush, and selective `.flow-sync.json` persistence | [lib/model-tools](../../apps/server/server/lib/model-tools/.context/state-machines.md#sandbox-bash-call) |

## Packages

| Machine | State of | Page |
|---|---|---|
| Command | One command the server may not have received, from the journal to its stored outcome | [command-driver](../../packages/command-driver/.context/state-machines.md) |
| Thread socket | The shared WebSocket and its handshake | [thread-client](../../packages/thread-client/.context/state-machines.md) |
| Thread subscription, client half | One thread's subscription and replay | [thread-client](../../packages/thread-client/.context/state-machines.md) |
| Hand-back and Stop commands | One Stop press, or one request to take queued messages back | [thread-client](../../packages/thread-client/.context/state-machines.md) |

## App

| Machine | State of | Page |
|---|---|---|
| Document session status | One open document's connection to the server | [core/editor](../../apps/app/src/core/editor/.context/state-machines.md) |
| Session registry room | What the registry holds for one room of a document | [core/editor](../../apps/app/src/core/editor/.context/state-machines.md) |
| Room connection | One room's socket to `/ws/loro` (a document's Live or fork, or a tree list) | [core/transport](../../apps/app/src/core/transport/.context/state-machines.md) |
| Release | Whether this tab's code is current, deployed under, or must reload | [client/release](../../apps/app/src/client/release/.context/state-machines.md) |
| Account lifetime | Whether the signed-in account's features, its document sessions among them, take new work | [client/account](../../apps/app/src/client/account/.context/state-machines.md) |
| Tree list connection | One tab's view of its list's connection | [core/tree-list](../../apps/app/src/core/tree-list/.context/state-machines.md) |
| Sync pill outage phase | Whether the pill is awaiting or confirming an outage | [features/editor](../../apps/app/src/features/editor/.context/state-machines.md) |
| Right margin and view mode | Which margin panel is open (comments, references, or closed) under the active view mode | [features/editor](../../apps/app/src/features/editor/.context/state-machines.md#right-margin-and-view-mode) |
| AI check finding card | Whether an underline's card is closed, shown on hover, or pinned by a click or Alt+Enter | [features/editor](../../apps/app/src/features/editor/.context/state-machines.md#ai-check-finding-card) |
| Upload store | One file being sent from the editor or composer, plus server-status checks for foreign tokens | [core/uploads](../../apps/app/src/core/uploads/.context/state-machines.md) |
| Foreign upload status | What an editor learns about an upload token owned elsewhere | [core/uploads](../../apps/app/src/core/uploads/.context/state-machines.md#foreign-token-server-check) |
| Chat submission | One sent message, from the journal to the server's answer | [client/chat-submissions](../../apps/app/src/client/chat-submissions/.context/state-machines.md) |
| Composer toolbar | Which toolbar surface is open, and whether it is locked | [composer-toolbar](../../apps/app/src/features/chat/composer/toolbar/.context/state-machines.md) |
| Composer Work binding | One chat’s optimistic Work change while its request runs | [features/chat](../../apps/app/src/features/chat/.context/state-machines.md#composer-work-binding) |
| Queued control | One compaction or write-mode switch waiting behind a running reply | [features/chat](../../apps/app/src/features/chat/.context/state-machines.md) |
| Fork and handoff creation | A chat created from another, before the server has it | [features/chat](../../apps/app/src/features/chat/.context/state-machines.md) |
| Message edit | Whether the composer is editing an earlier writer message or compaction divider (`idle`, `editing`, `submitting`) | [features/chat](../../apps/app/src/features/chat/.context/state-machines.md#message-edit) |
| Branch switch | One version switch request (`idle`, `switching`, `uncertain`) | [features/chat](../../apps/app/src/features/chat/.context/state-machines.md#branch-switch) |
| Import creation, local upload phase | This tab's part in an import | [features/import](../../apps/app/src/features/import/.context/state-machines.md) |
| Draft paragraph text | Whether a draft paragraph reads Live or its own text doc | [document model](../../packages/document-model/.context/state-machines.md) |
| Discarded change | A change held by a Discard record until Undo, an unread draft write, or fork retirement | [document model](../../packages/document-model/.context/state-machines.md#discarded-changes) |
| Review changes | Whether a draft page reviews its changes, against what, and the change in focus | [features/draft-review](../../apps/app/src/features/draft-review/.context/state-machines.md) |
| Writing comment attachment | Whether chapter text in the selected view links to the comment | [comments](../../apps/server/server/domains/comments/.context/CONTEXT.md) |
| A press's Undo | One Apply or Discard, shared between its result notice and the editor | [features/draft-review](../../apps/app/src/features/draft-review/.context/state-machines.md#a-presss-undo) |
| A reply’s Undo and Redo | The card names one Undo across Live and drafts; the stored command ID lets reloads offer Redo | [features/draft-review](../../apps/app/src/features/draft-review/.context/state-machines.md#a-replys-undo-and-redo) |
| Package Save word | What the last Save or Undo of one Agent package says where its state shows | [features/agents](../../apps/app/src/features/agents/.context/state-machines.md) |
| Save Undo | One package Save’s Undo offer and its settlement | [features/agents](../../apps/app/src/features/agents/.context/state-machines.md#save-undo) |
| Definition view | Fields, held fields, or Source for one open Agent or skill file | [features/agents](../../apps/app/src/features/agents/.context/state-machines.md#definition-view-properties--raw) |
| Agent import | One Agent package import, surviving dialog close during import | [features/agents](../../apps/app/src/features/agents/.context/state-machines.md#agent-import) |
| Package Update | One import package's in-flight Update or Undo update and its last result, surviving dialog close | [features/agents](../../apps/app/src/features/agents/.context/state-machines.md#package-update) |
| Sidebar version | Whether the sidebar and its actions show live or the picked Work's tree, and the focus-scoped sidebar Undo shortcut | [features/project](../../apps/app/src/features/project/.context/tree-version-state-machine.md) |
| Panes | What main and the side show, and where an opened item lands | [features/project](../../apps/app/src/features/project/.context/pane-state-machine.md) |
| Live document binding | One editor pane's hold on an open document | [features/project/context](../../apps/app/src/features/project/context/.context/state-machines.md) |
| Local detector | Device state shared across tabs (Cache API install, On/Off, failure record), one worker start attempt per lock, and the owning editor's single-drain scoring queue | [core/prose-check](../../apps/app/src/core/prose-check/.context/state-machines.md) |
| Server feed | The debug overlay's event stream | [features/debug](../../apps/app/src/features/debug/.context/state-machines.md) |

## Site

| Machine | State of | Page |
|---|---|---|
| Landing autoplay | Whether the landing page is scrolling its story by itself | [landing](../../apps/www/src/features/landing/.context/state-machines.md) |

## What is left out

State computed from other state on each read gets no page (derived status badges, swap previews, undo-part summaries). Two-way toggles and one-shot results are left out too.
