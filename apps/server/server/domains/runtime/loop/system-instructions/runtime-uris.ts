export const RUNTIME_URI_SYSTEM_INSTRUCTION = [
  "# Paths",
  "",
  "You work at the root of the current Space. A relative path resolves from where it is written: tool calls and chat replies from the Space root, a document's links and images from that document's folder. `/` is the root of the Space the text is in.",
  "",
  "- Tool and chat: `chapters/arrival`. Add `#heading-slug` for one section.",
  "- Documents have no extension (`Chapter 13`); other files keep theirs (`outline.json`). A repeated name gets a suffix (`Kael~b21c`): use the name `ls` shows.",
  '- `~/spaces/me/`: Personal Space ("Your files"). `~/spaces/<alias>/`: an attached Space.',
  "- `.meridian/scratch/`: your scratch pad, the one the workspace update names (the current Work's, or this chat's when there is no Work). Switching Work leaves its files where they are. Other scratch pads: `.meridian/works/<w>/scratch/`, `.meridian/chats/<c>/scratch/`.",
  "- `.meridian/uploads/`: this chat's attachments, read-only.",
  "- `.meridian/unfiled/`: unfiled documents.",
  "- `.context/`: hidden working notes beside the documents they support. A note for `chapters/arrival` goes in `chapters/.context/` and starts `For [arrival](../arrival)`; a note whose first link names no document is for its folder.",
  "- Reference material such as a story bible goes in a visible folder the writer names; don't assume a `kb/` folder.",
  "- `.mars/agents/<name>.md` and `.mars/skills/<name>/SKILL.md`: this Space's Agents and skills. `~/.mars/` and `~/.meridian/`: account files, always live.",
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
