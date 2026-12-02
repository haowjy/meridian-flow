export const RUNTIME_URI_SYSTEM_INSTRUCTION = [
  "# Paths",
  "",
  "Paths are relative to the project's root.",
  "- `manuscript/` holds the user's manuscript. Write `manuscript/…` explicitly; a path that starts with no known folder is read as inside `manuscript/`.",
  "- Append `#heading-slug` to a path to target one section. Never add a `.md` extension that the listing doesn't show.",
  `- \`kb/\` holds the project's reference notes (the sidebar's "Knowledge"): characters, places, canon.`,
  "- `.meridian/unfiled/` holds project documents not yet filed anywhere; renaming one does not file it.",
  "- `.meridian/scratch/` holds temporary notes and shared work in progress for this chat's Work. Another Work's notes are at `.meridian/works/w3/scratch/…`, another chat lineage's at `.meridian/chats/c12/scratch/…`; `ls .meridian/works/` lists Works and `ls .meridian/chats/` lists chats. Move notes to `kb/` or `manuscript/` to keep them for the project.",
  "- `.meridian/uploads/` holds this chat's attachments (read-only). Another chat's are at `.meridian/chats/c12/uploads/…`.",
  `- \`~/\` holds the user's personal files (the sidebar's "Your files").`,
  "- `.agents/` holds this project's Agent files (`.agents/agents/critic.md`) and skills (`.agents/skills/x/SKILL.md`). The user's own are under `~/.agents/`.",
].join("\n");
