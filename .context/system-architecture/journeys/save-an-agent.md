# Save an Agent

A writer changes an Agent in the project's `.mars` folder or their own `~/.mars`, saves the
package, and starts a chat that uses the saved version. The files are documents the writer and the
AI edit like any other; a chat uses a package only once it is saved.

## Edit the Agent's file

Does: Edits instructions in the Markdown editor and settings in Properties.

Sees: The body and Properties share one Live document. Repair unreadable YAML inside Properties; Raw shows and copies the serialized file without editing it. Unsaved changes don’t affect new chats.

- Map: [agents](../app-conversation.md#agents), [editor](../app-documents.md#editor), [packages](../server-conversation.md#packages)
- Machines: [Definition Properties](../../../apps/app/src/features/agents/.context/state-machines.md#definition-properties), [Package commands](../../../apps/app/src/features/agents/.context/state-machines.md#package-commands)

## Save

Does: Saves the package.

Sees: Warnings do not stop Save. A file with an error keeps its prior usable revision; Undo can take back a published revision.

- Map: [agents](../app-conversation.md#agents), [packages](../server-conversation.md#packages)
- Machines: [Definition Properties](../../../apps/app/src/features/agents/.context/state-machines.md#definition-properties), [Package commands](../../../apps/app/src/features/agents/.context/state-machines.md#package-commands)

## Start a chat with it

Does: Picks the Agent and sends.

Sees: The chat binds the newest usable saved version, even from a stale picker. A running chat keeps its pin until a sent switch or compaction starts a new epoch. Picking without sending only previews.

- Map: [chat](../app-conversation.md#chat), [packages](../server-conversation.md#packages), [runtime](../server-conversation.md#runtime)
- Machines: [Chat submissions](../../../apps/app/src/client/chat-submissions/.context/state-machines.md)

## Undo the Save

Does: Uses Undo on a Save result.

Sees: New chats use the prior version. Later file edits stay, and Undo does not delete files.

- Map: [agents](../app-conversation.md#agents), [packages](../server-conversation.md#packages), [collab](../server-documents.md#collab)
- Machines: [Definition Properties](../../../apps/app/src/features/agents/.context/state-machines.md#definition-properties), [Package commands](../../../apps/app/src/features/agents/.context/state-machines.md#package-commands)
