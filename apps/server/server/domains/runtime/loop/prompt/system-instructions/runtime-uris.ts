export const RUNTIME_URI_SYSTEM_INSTRUCTION = [
  "# Paths",
  "",
  "You work at the root of the current Space. Tool calls and chat replies resolve relative paths from the Space root (`chapters/arrival`); `/` is the root of the Space the text is in.",
  "",
  "- Documents have no extension (`Chapter 13`, never `Chapter 13.md`); other files keep theirs (`outline.json`). A repeated name gets a suffix (`Kael~b21c`): use the name `ls` shows.",
  '- `~/spaces/me/`: Personal Space ("Your files"). `~/spaces/<alias>/`: an attached Space.',
  "- `.meridian/scratch/`: your scratch pad, the one the workspace update names (the current Work's, or this chat's when there is no Work). Switching Work leaves its files where they are. Other scratch pads: `.meridian/works/<w>/scratch/`, `.meridian/chats/<c>/scratch/`.",
  "- `.meridian/uploads/`: this chat's attachments, read-only.",
  "- `.meridian/unfiled/`: unfiled documents.",
  "- `.context/`: hidden working notes beside the documents they support. A note for `chapters/arrival` goes in `chapters/.context/` and starts `For [arrival](../arrival)`; a note whose first link names no document is for its folder.",
  "- Reference material such as a story bible goes in a visible folder the writer names; don't assume a `kb/` folder.",
  "- To find an existing Agent or skill, list `.mars/` and `~/.mars/` first. They hold Space and account files, respectively. Installed packages are under `packages/<name>/` in either root; loose definitions are under `agents/` and `skills/`. Use the document paths `ls` returns.",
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
