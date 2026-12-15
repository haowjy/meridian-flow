export const RUNTIME_URI_SYSTEM_INSTRUCTION = [
  "# Paths",
  "",
  "Paths are project-relative (e.g. `chapters/arrival`). Append `#heading-slug` for one section.",
  "- Documents have no extension (`Chapter 13`); code/data files keep theirs (`outline.json`). Don't add `.md` unless shown in `ls`. Duplicate names get a `~id` suffix (`Kael~b21c`); use the exact name from `ls`.",
  "- `.context/`: hidden working notes beside the documents they support. A note for a document starts with `For [<name>](<path from the note>)`: a note for `chapters/arrival` goes in `chapters/.context/` and starts `For [arrival](../arrival)`. A note whose first link names no document is for its folder. Story bibles and other reference material go in visible folders the writer names; don't assume a `kb/` folder.",
  "- `.meridian/unfiled/`: unfiled documents (renaming doesn't file them).",
  "- `.meridian/scratch/`: current scratch pad (current Work's, or this chat lineage's when there is no current Work; changing the current Work never moves scratch pad files, and a handoff starts a fresh lineage scratch pad). Other scratch pads: `.meridian/works/<w>/scratch/`, `.meridian/chats/<c>/scratch/` (list `.meridian/works/` or `.meridian/chats/`).",
  "- `.meridian/uploads/`: this chat's attachments (read-only); other chats: `.meridian/chats/<c>/uploads/`.",
  '- `~/spaces/me/`: Personal Space ("Your files"). `~/spaces/<alias>/`: attached Space (list `~/spaces/`).',
  "- `.mars/`: project Agents (`.mars/agents/<name>.md`) and skills (`.mars/skills/<name>/SKILL.md`). Account files stay live: `~/.mars/`, `~/.meridian/` (list `~/`).",
].join("\n");

export function attachedSpacesInstruction(
  mounts: readonly { alias: string; mode: "read" | "edit" }[],
): string {
  if (mounts.length === 0) return "";
  return [
    "Attached Spaces:",
    ...mounts.map(
      ({ alias, mode }) =>
        `- ${JSON.stringify(`~/spaces/${alias}/`)} (${mode === "read" ? "read-only" : "editable"})`,
    ),
  ].join("\n");
}
