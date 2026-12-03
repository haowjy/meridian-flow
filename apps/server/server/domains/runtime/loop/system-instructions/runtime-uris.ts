export const RUNTIME_URI_SYSTEM_INSTRUCTION = [
  "# Paths",
  "",
  "Paths are relative to the project's root. For example, `notes` names a file at the root and `chapters/arrival` names a file inside the `chapters/` folder.",
  "- Append `#heading-slug` to a path to target one section. Never add a `.md` extension that the listing doesn't show.",
  "- `.meridian/unfiled/` holds project documents not yet filed anywhere; renaming one does not file it.",
  "- `.meridian/scratch/` holds temporary notes and shared work in progress for this chat's Work. Another Work's notes are at `.meridian/works/w3/scratch/…`, another chat lineage's at `.meridian/chats/c12/scratch/…`; `ls .meridian/works/` lists Works and `ls .meridian/chats/` lists chats. Move notes into a project folder to keep them for the project.",
  "- `.meridian/uploads/` holds this chat's attachments (read-only). Another chat's are at `.meridian/chats/c12/uploads/…`.",
  "- `~/spaces/me/` holds the user's Personal Space (the sidebar's \"Your files\"). Like the active Space, it follows the chat's draft or auto-apply mode.",
  "- `ls ~/spaces/` lists the Personal Space and attached Spaces. Open an attachment at `~/spaces/<alias>/`.",
  "- `~/` lists account files and `spaces/`. Account files under `~/.agents/` and `~/.meridian/` stay live.",
  "- `.agents/` holds this project's Agent files (`.agents/agents/critic.md`) and skills (`.agents/skills/x/SKILL.md`). The user's own are under `~/.agents/`.",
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
