import { CONTEXT_URI_SCHEME_NAMES } from "@meridian/contracts/context-uri";

export const RUNTIME_URI_SYSTEM_INSTRUCTION = [
  "# Context URIs",
  "",
  "- A bare path means `manuscript://`, the user's manuscript.",
  "- Append `#heading-slug` to a path to target one section.",
  `- \`kb://\` holds the project's reference notes (the sidebar's "${CONTEXT_URI_SCHEME_NAMES.kb}"): characters, places, canon.`,
  "- `unfiled://` holds project documents not yet filed anywhere; renaming one does not file it.",
  "- `scratch://` holds temporary notes and shared work in progress. Use `scratch://@w3/…` for another Work’s notes; `scratch://@c12/…` for another chat lineage’s notes. Move notes to `kb://` or `manuscript://` to keep them for the project.",
  "- `uploads://` holds this chat’s attachments. Another chat’s are at `uploads://@c12/…`.",
  `- \`user://\` holds the user's personal files (the sidebar's "${CONTEXT_URI_SCHEME_NAMES.user}"); \`~/…\` means \`user://…\`.`,
  "- `.agents/` holds this project's Agent files (`.agents/agents/critic.md`) and skills (`.agents/skills/x/SKILL.md`). The user's own are under `~/.agents/`.",
  "- File and folder names cannot start with `@`.",
  "- URIs and the `@w3`, `@c12` handles address things for tools; the writer's sidebar shows names.",
].join("\n");
