import type { Handle, Unsafe } from "mdast-util-to-markdown";
import type { MdastBlock, MdastInline } from "../ast.js";

export type BlockEscapeFacts = {
  hasPairedTilde: boolean;
  hasBracketSyntax: boolean;
  hasPairedStar: boolean;
};

let activeFacts: BlockEscapeFacts | null = null;
const listLeadBlocks = new WeakSet<object>();

export function markListLead(block: object): void {
  listLeadBlocks.add(block);
}

export function withBlockEscapeFacts<T>(block: MdastBlock | undefined, run: () => T): T {
  if (!block || (block.type !== "paragraph" && block.type !== "heading")) return run();
  const previous = activeFacts;
  const children = (block as { children?: readonly MdastInline[] }).children;
  activeFacts = analyzeBlock(children ?? [], listLeadBlocks.has(block));
  try {
    return run();
  } finally {
    activeFacts = previous;
  }
}

function analyzeBlock(children: readonly MdastInline[], inListItem: boolean): BlockEscapeFacts {
  let tildeCount = 0;
  let hasBracketSyntax = false;
  let hasEmphasisMark = false;
  let text = "";

  const walk = (nodes: readonly MdastInline[]) => {
    for (const node of nodes) {
      if (node.type === "text") {
        text += node.value;
      } else if (node.type === "delete") {
        tildeCount += 2;
        walk(node.children as readonly MdastInline[]);
      } else if (node.type === "emphasis" || node.type === "strong") {
        hasEmphasisMark = true;
        walk(node.children as readonly MdastInline[]);
      } else if (node.type === "link") {
        hasBracketSyntax = true;
        walk(node.children as readonly MdastInline[]);
      } else if (node.type === "image") {
        hasBracketSyntax = true;
      } else if (node.type === "break" || node.type === "html") {
        text += "\n";
      }
    }
  };
  walk(children);

  for (let i = 0; i < text.length; i++) {
    if (text[i] === "~") tildeCount++;
  }

  if (
    !hasBracketSyntax &&
    (text.includes("](") ||
      text.includes("][") ||
      text.includes("]:") ||
      text.includes("[^") ||
      (inListItem && /^\[[ xX]\](?:$|\s)/.test(text)))
  ) {
    hasBracketSyntax = true;
  }

  return {
    hasPairedTilde: tildeCount >= 2,
    hasBracketSyntax,
    hasPairedStar: hasEmphasisMark ? text.includes("*") : hasFlankingStarPair(text),
  };
}

/**
 * True when `*` runs in plain text could pair as CommonMark emphasis/strong.
 * A single `*` run (e.g. `2*3`, `https://.../a_b*c`, or a thematic break `***`
 * whose first `*` is escaped by `atBreak`) and space-isolated `*` (`a * b * c`)
 * cannot form emphasis.
 */
function hasFlankingStarPair(text: string): boolean {
  let nonIsolatedRuns = 0;
  for (let i = 0; i < text.length; ) {
    if (text[i] !== "*") {
      i++;
      continue;
    }
    const start = i;
    while (i < text.length && text[i] === "*") i++;
    const before = start === 0 ? " " : text[start - 1];
    const after = i === text.length ? " " : text[i];
    if (!/\s/.test(before) || !/\s/.test(after)) {
      nonIsolatedRuns++;
      if (nonIsolatedRuns >= 2) return true;
    }
  }
  return false;
}

function shouldKeepUnsafe(rule: Unsafe, facts: BlockEscapeFacts, inLabel: boolean): boolean {
  if (!facts.hasPairedTilde && rule.character === "~") return false;
  if (!facts.hasBracketSyntax && !inLabel && rule.character === "[") return false;
  if (!facts.hasPairedStar && rule.character === "*" && !rule.atBreak) return false;
  return true;
}

export function withMinimalTextEscaping(base: Handle): Handle {
  return (node, parent, state, info) => {
    const facts = activeFacts;
    if (!facts) return base(node, parent, state, info);
    const inLabel = state.stack.includes("label");
    const original = state.unsafe;
    state.unsafe = original.filter((rule) => shouldKeepUnsafe(rule, facts, inLabel));
    try {
      return base(node, parent, state, info);
    } finally {
      state.unsafe = original;
    }
  };
}

/**
 * Removes remark-gfm's autolink-literal `unsafe` rules (`@`, `www.`, `http(s):/`).
 * `markdown()` already runs `postParse: demoteAutolinks`, so bare URLs and emails
 * parse back as plain text without escaping.
 */
export function stripGfmAutolinkEscapes(this: { data(key: string): unknown }): void {
  const extensions = this.data("toMarkdownExtensions") as
    | Array<{ extensions?: Array<{ unsafe?: Unsafe[] }> }>
    | undefined;
  if (!Array.isArray(extensions)) return;
  for (const ext of extensions) {
    for (const sub of ext.extensions ?? []) {
      if (!Array.isArray(sub.unsafe)) continue;
      sub.unsafe = sub.unsafe.filter(
        (rule) =>
          !(
            (rule.character === "@" && rule.before === "[+\\-.\\w]") ||
            (rule.character === "." && rule.before === "[Ww]{3}") ||
            (rule.character === ":" && rule.before === "[PSps]" && rule.after === "\\/")
          ),
      );
    }
  }
}
