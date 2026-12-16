# features/agents — Agent identity, selection and Agent files

## Start here

- [selection](AgentPicker.tsx)
- [file identity](agent-file-document.ts)
- [Save and Undo](PackageSave.tsx)
- [packages manager state](agents-manager-store.ts)
- [Properties and Raw](definition/DefinitionDocumentHost.tsx)
- [package commands](../../client/query/agent-commands.ts)

- Creation reserves exact catalog-entry and definition-revision IDs, General
  included: it is a real system catalog entry. Existing conversations display
  their retained definition; slugs can change, so looking one up would rewrite
  history.
- The picker only selects, from saved versions. Unavailable Agents cannot be picked. Use Flow's sentence
  for a finding and Mars's words as the fallback
  (`findings.ts`). Save diagnostics attach to the file that owns them, including the manifest.
- A package's Save state is the files query's with the command journal projected over it; `PackageSave` (`PackageSave.tsx`) is its
  one look, wherever it shows.
- Writer-facing UI names scopes `This Space`, `All my Spaces`, and `Built in`. Do not display `.mars/` or `~/.mars/` directory paths in writer-facing UI.
- Agents are identified by name; avatar imagery is for humans.

Selection, identity and Agent-file surfaces: [`.context/CONTEXT.md`](.context/CONTEXT.md).
