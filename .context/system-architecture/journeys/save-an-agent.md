# Save an Agent

A writer changes an Agent in the project's `.mars` folder or their own `~/.mars`, saves the
package, and starts a chat that uses the saved version. The files are documents the writer and the
AI edit like any other; a chat uses a package only once it is saved.

## Edit the Agent's file

Does: opens an Agent or skill from the Agents tab. In Fields, edits the settings above the instruction body; Source shows and edits the raw Markdown. For a new Agent or skill, uses the new-file action in the Agents tab. To start a package from scratch, makes
a folder under `packages/`, chooses New file in that folder and names it `mars.toml`. New file
and Rename take the full filename; a suffix doesn't change how the editor stores the text.
To see the package's files, chooses Open folder on the Agent row. Space files or Your files
opens the containing folder: Space files exposes `.mars/` for that visit, and the
Agents tab opens a folder view for `~/.mars/`. Your files stays on Personal Space.

Sees: Fields and Source edit the same autosaved document. Unreadable frontmatter opens in Source; if it breaks while Fields is open, the last readable fields stay visible but read-only. The file reads "Unsaved" until the package is published. New chats still use the version before.

- Map: [agents](../app-conversation.md#agents), [editor](../app-documents.md#editor), [packages](../server-conversation.md#packages)
- Machines: [Definition view](../../../apps/app/src/features/agents/.context/state-machines.md#definition-view-fields--source), [Package Save word](../../../apps/app/src/features/agents/.context/state-machines.md)

## Save

Does: presses Save on the package's heading or on the open file, or Save all.

Sees: which files saved and what stopped the others. An edit with an Error stays Unsaved with
its error in the editor; an earlier saved version still runs, if there was one. This also applies
to `mars.toml`. Warnings, such as a model Flow doesn't offer or an Agent that grants
`save_agents` without `edit`, appear in the editor and the result without stopping the Save.
Undo is offered when Save published a revision. An Agent can name skills or subagents from any saved package in the project catalog.
A name the catalog cannot resolve or a tool name Flow does not know is a warning.

- Map: [agents](../app-conversation.md#agents), [packages](../server-conversation.md#packages)
- Machines: [Definition view](../../../apps/app/src/features/agents/.context/state-machines.md#definition-view-fields--source), [Package Save word](../../../apps/app/src/features/agents/.context/state-machines.md)

## Start a chat with it

Does: picks the Agent and sends a message.

Sees: an Agent with no `mode` appears in the chat picker and in the subagent roster
when another Agent lists it. `mode: primary` is shown in the chat picker and
`mode: subagent` is shown in the subagent roster. A rostered Agent can still be
spawned by name whether or not it appears in the prompt. An Agent can also start
a chat by name regardless of mode. `user-invocable: false` still hides it from
the picker and prevents binding it to a chat.

The chat starts on the newest usable saved version of that Agent, even from a picker
that was open before the Save. A running chat keeps its pinned Agent and skill files
unless a sent Agent switch or compaction starts a new prompt epoch. Picking another Agent without sending previews the switch. Tool and connection changes can reach the next reply without replacing the pinned Agent. A name
still in the Agent file keeps its pin if the package is no longer saved.

- Map: [chat](../app-conversation.md#chat), [packages](../server-conversation.md#packages), [runtime](../server-conversation.md#runtime)
- Machines: [Chat submissions](../../../apps/app/src/client/chat-submissions/.context/state-machines.md)

## Undo the Save

Does: presses Undo beside "Saved", or on the AI's Save card.

Sees: new chats go back to the version before. Its text is merged into the files: an edit made since stays, where the writer changed the same text theirs stays, and no file is deleted. The package reads Unsaved if anything differs.

- Map: [agents](../app-conversation.md#agents), [packages](../server-conversation.md#packages), [collab](../server-documents.md#collab)
- Machines: [Definition view](../../../apps/app/src/features/agents/.context/state-machines.md#definition-view-fields--source), [Package Save word](../../../apps/app/src/features/agents/.context/state-machines.md)
