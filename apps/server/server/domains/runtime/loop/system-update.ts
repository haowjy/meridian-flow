import type { SystemUpdateSection } from "../../threads/domain/turn-metadata.js";

export const systemUpdate = (text: string, hints?: string) =>
  `<system_update>\n${hints ? `${text}\n\nHints:\n${hints}` : text}\n</system_update>`;

export const SYSTEM_UPDATE_HINTS: Readonly<Partial<Record<SystemUpdateSection, string>>> = {
  compaction_notes:
    "Scratch is shared working state, not a handoff for your next context: don't write a handoff file, because the compaction summary carries that context forward. End this step without tools if nothing needs updating.",
  compaction_summary: "Continue from the summary without redoing finished work.",
};
