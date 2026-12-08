import type { Extension } from "mdast-util-from-markdown";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { type PluggableList, type Processor, unified } from "unified";

export function markdownParser(plugins: PluggableList = []) {
  return unified().use(remarkParse).use(positionedGfm).use(plugins);
}

/** Keep GFM token positions; its legacy text transform invents positionless links even from escaped URLs. */
function positionedGfm(this: Processor): void {
  remarkGfm.call(this);
  // Depends on remark-gfm's extension shape; the bare-prose round-trip row guards upgrades.
  const extensions = this.data().fromMarkdownExtensions ?? [];
  const removeLegacyAutolinks = (extension: Extension | Extension[]): void => {
    if (Array.isArray(extension)) {
      extension.forEach(removeLegacyAutolinks);
    } else if (extension.enter?.literalAutolink) {
      extension.transforms = [];
    }
  };
  extensions.forEach(removeLegacyAutolinks);
}

const sourceParser = markdownParser().freeze();

export function markdownSourceBlocks(source: string): {
  start: number;
  end: number;
  heading?: { level: number; label: string };
}[] {
  const tree = sourceParser.parse(source);
  return tree.children.flatMap((block) => {
    const start = block.position?.start.offset;
    const end = block.position?.end.offset;
    if (start === undefined || end === undefined) return [];
    return [
      {
        start,
        end,
        ...(block.type === "heading"
          ? {
              heading: { level: block.depth, label: block.children.map(labelOf).join("") },
            }
          : {}),
      },
    ];
  });
}

type LabelNode = {
  type: string;
  value?: string;
  alt?: string | null;
  children?: readonly LabelNode[];
};

function labelOf(node: LabelNode): string {
  return node.value ?? node.alt ?? node.children?.map(labelOf).join("") ?? "";
}

type PlainTextNode = {
  type: string;
  value?: string;
  alt?: string | null;
  children?: readonly PlainTextNode[];
};

/** The words of a parsed Markdown node, without markup; block children join with a space. */
export function markdownPlainText(node: PlainTextNode): string {
  switch (node.type) {
    case "html":
      return "";
    case "break":
      return " ";
    case "root":
    case "blockquote":
    case "list":
    case "listItem":
    case "table":
    case "tableRow":
      return node.children?.map(markdownPlainText).join(" ") ?? "";
    default:
      return node.value ?? node.alt ?? node.children?.map(markdownPlainText).join("") ?? "";
  }
}
