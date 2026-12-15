import { t } from "@lingui/core/macro";
import { HEADING_LEVELS, type HeadingLevel } from "@meridian/prosemirror-schema";

import type { EditorAnchor } from "@/core/editor/anchors";
import { defaultDiagramProvider } from "@/core/editor/diagrams";
import type { SlashCommandCatalog, SlashCommandItem } from "@/core/editor/extensions/slash";
import { blockTypeLabel } from "../toolbar";

function diagramName(): string {
  return defaultDiagramProvider().name;
}

const UNFILTERED_HEADING_LEVELS = 3;

function headingAliases(level: HeadingLevel): string[] {
  if (level === 1) return [t`title`, t`section`];
  if (level === 2) return [t`subsection`];
  return [];
}

function headingItem(level: HeadingLevel): SlashCommandItem {
  return {
    id: `heading-${level}`,
    group: "text",
    label: blockTypeLabel(`heading${level}`),
    aliases: [`h${level}`, ...headingAliases(level)],
    onlyWhenSearched: level > UNFILTERED_HEADING_LEVELS,
  };
}

export function documentSlashCatalog(
  requestImageUpload: (at: EditorAnchor) => void,
): SlashCommandCatalog {
  return {
    menuLabel: t`Insert block`,
    groupLabels: { text: t`Text`, insert: t`Insert` },
    requestImageUpload,
    items: [
      ...HEADING_LEVELS.map(headingItem),
      { id: "bullet-list", group: "text", label: t`Bulleted list`, aliases: [t`list`, t`ul`] },
      { id: "numbered-list", group: "text", label: t`Numbered list`, aliases: [t`ordered`, t`ol`] },
      {
        id: "task-list",
        group: "text",
        label: t`To-do list`,
        aliases: [t`task`, t`checklist`, t`checkbox`],
      },
      { id: "quote", group: "text", label: t`Quote`, aliases: [t`blockquote`, t`epigraph`] },
      {
        id: "divider",
        group: "text",
        label: t`Divider`,
        aliases: [t`scene break`, t`hr`, t`rule`],
      },
      {
        id: "table",
        group: "insert",
        label: t`Table`,
        aliases: [t`grid`, t`stat block`, t`status`, t`litrpg`],
        hint: t`3 by 3, header row`,
      },
      {
        id: "diagram",
        group: "insert",
        label: t`Diagram`,
        aliases: [t`flowchart`, t`chart`, diagramName().toLowerCase()],
        hint: diagramName(),
      },
      { id: "code", group: "insert", label: t`Code block`, aliases: [t`fence`, t`codeblock`] },
      {
        id: "comment",
        group: "insert",
        label: t`Comment block`,
        aliases: [t`comment`, t`note`, t`html comment`, t`obsidian`],
      },
      {
        id: "image",
        group: "insert",
        label: t`Image`,
        aliases: [t`picture`, t`photo`, t`upload`],
        hint: t`Upload or paste`,
      },
      {
        id: "property",
        group: "insert",
        label: t`Property`,
        aliases: [t`properties`, t`tags`, t`frontmatter`, t`yaml`, t`metadata`],
      },
    ],
  };
}
