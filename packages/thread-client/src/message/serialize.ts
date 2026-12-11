import type { SubmittedReference, UserMessageBlock } from "@meridian/contracts/protocol";
import {
  type NestedNode,
  type NestingAttrs,
  nestNodes,
  nestTree,
} from "@meridian/prosemirror-schema";
import { parseReferenceNodeAttrs, referenceOccurrence, skillOccurrence } from "./occurrences";
import type { MessageDoc, MessageMark, ParsedReferenceNode, SerializedMessage } from "./types";

function longestBacktickRun(value: string): number {
  let max = 0;
  let current = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "`") {
      current += 1;
      if (current > max) max = current;
    } else {
      current = 0;
    }
  }
  return max;
}

function hasAuthoredContent(node: MessageDoc): boolean {
  if (node.type === "text") return Boolean(node.text && node.text.length > 0);
  if (node.type === "reference" || node.type === "composerSkill") return true;
  if (node.type === "horizontal_rule") return true;
  return (node.content ?? []).some(hasAuthoredContent);
}

function isPlainParagraph(node: MessageDoc | undefined): boolean {
  if (!node || node.type !== "paragraph") return false;
  if (node.attrs?.level != null) return false;
  return typeof node.attrs?.path !== "string" || node.attrs.path.length === 0;
}

function linkHrefOf(marks?: readonly MessageMark[]): string | null {
  const href = marks?.find((mark) => mark.type === "link")?.attrs?.href;
  return typeof href === "string" && href.length > 0 ? href : null;
}

function hasMark(marks: readonly MessageMark[] | undefined, type: string): boolean {
  return Boolean(marks?.some((mark) => mark.type === type));
}

function withoutMark(
  marks: readonly MessageMark[] | undefined,
  type: string,
): readonly MessageMark[] | undefined {
  if (!marks?.length) return undefined;
  const next = marks.filter((mark) => mark.type !== type);
  return next.length > 0 ? next : undefined;
}

function stripMark(nodes: readonly MessageDoc[], type: string): MessageDoc[] {
  return nodes.map((node) => ({ ...node, marks: withoutMark(node.marks, type) }));
}

const STYLE_MARKS: readonly { type: string; fence: string }[] = [
  { type: "strong", fence: "**" },
  { type: "em", fence: "*" },
  { type: "strike", fence: "~~" },
];

function rawInlineText(node: MessageDoc, linePrefix: string): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hard_break") return `\n${linePrefix}`;
  if (node.type === "composerSkill") {
    const slug = node.attrs?.slug;
    return typeof slug === "string" && slug ? `/${slug}` : "";
  }
  if (node.type === "reference") {
    const value = parseReferenceNodeAttrs(node.attrs);
    return value ? referenceOccurrence(value).text : "";
  }
  return (node.content ?? []).map((child) => rawInlineText(child, linePrefix)).join("");
}

export function serializeMessageDoc(
  doc: MessageDoc,
  options: { onReference?: (reference: ParsedReferenceNode) => void } = {},
): SerializedMessage {
  const blocks: UserMessageBlock[] = [];
  const references = new Map<string, SubmittedReference>();
  const activatedSkillSlugs: string[] = [];
  const seenSkillSlugs = new Set<string>();
  let text = "";
  const emitText = (value: string) => {
    if (!value) return;
    text += value;
    const last = blocks.at(-1);
    if (last?.type === "text") last.text += value;
    else blocks.push({ type: "text", text: value });
  };

  const emitUnmarkedInline = (node: MessageDoc, linePrefix: string) => {
    if (node.type === "text") return emitText(node.text ?? "");
    if (node.type === "hard_break") return emitText(`\n${linePrefix}`);
    if (node.type === "composerSkill") {
      const slug = node.attrs?.slug;
      if (typeof slug === "string" && slug) {
        if (!seenSkillSlugs.has(slug)) {
          seenSkillSlugs.add(slug);
          activatedSkillSlugs.push(slug);
        }
        const occurrence = skillOccurrence({
          slug,
          name: typeof node.attrs?.name === "string" ? node.attrs.name : "",
          description: typeof node.attrs?.description === "string" ? node.attrs.description : "",
        });
        blocks.push(occurrence);
        text += occurrence.text;
      }
      return;
    }
    if (node.type === "reference") {
      const value = parseReferenceNodeAttrs(node.attrs);
      if (!value) return;
      options.onReference?.(value);
      const occurrence = referenceOccurrence(value);
      blocks.push(occurrence);
      text += occurrence.text;
      if (value.kind === "folder") {
        const key = `folder:${value.folderId}\0${value.uri}`;
        references.set(key, { kind: "folder", folderId: value.folderId, uri: value.uri });
        return;
      }
      const key = `document:${value.documentId}\0${value.uri}`;
      if (!references.has(key)) {
        references.set(key, { kind: "document", documentId: value.documentId, uri: value.uri });
      }
      return;
    }
    walkInlineList(node.content ?? [], linePrefix);
  };

  const walkInlineList = (nodes: readonly MessageDoc[], linePrefix: string) => {
    let i = 0;
    while (i < nodes.length) {
      const first = nodes[i] as MessageDoc;
      const href = linkHrefOf(first.marks);
      if (href) {
        let j = i + 1;
        while (j < nodes.length && linkHrefOf(nodes[j]?.marks) === href) j += 1;
        emitText("[");
        walkInlineList(stripMark(nodes.slice(i, j), "link"), linePrefix);
        emitText(`](${href})`);
        i = j;
        continue;
      }
      if (hasMark(first.marks, "code")) {
        let j = i + 1;
        while (j < nodes.length && hasMark(nodes[j]?.marks, "code")) j += 1;
        const run = nodes.slice(i, j);
        const raw = run.map((child) => rawInlineText(child, linePrefix)).join("");
        const fence = "`".repeat(longestBacktickRun(raw) + 1);
        const pad = raw.startsWith("`") || raw.endsWith("`") ? " " : "";
        emitText(`${fence}${pad}`);
        for (const child of run) emitUnmarkedInline(child, linePrefix);
        emitText(`${pad}${fence}`);
        i = j;
        continue;
      }
      const style = STYLE_MARKS.find(({ type }) => hasMark(first.marks, type));
      if (style) {
        let j = i + 1;
        while (j < nodes.length && hasMark(nodes[j]?.marks, style.type)) j += 1;
        const run = stripMark(nodes.slice(i, j), style.type);
        let leading = "";
        let trailing = "";
        const firstNode = run[0];
        if (firstNode?.type === "text" && typeof firstNode.text === "string") {
          leading = firstNode.text.match(/^\s*/)?.[0] ?? "";
          if (leading) run[0] = { ...firstNode, text: firstNode.text.slice(leading.length) };
        }
        const lastNode = run.at(-1);
        if (lastNode?.type === "text" && typeof lastNode.text === "string") {
          trailing = lastNode.text.match(/\s*$/)?.[0] ?? "";
          if (trailing) {
            run[run.length - 1] = {
              ...lastNode,
              text: lastNode.text.slice(0, lastNode.text.length - trailing.length),
            };
          }
        }
        const hasCore = run.some((child) => child.type !== "text" || Boolean(child.text));
        if (!hasCore) {
          emitText(leading + trailing);
        } else {
          if (leading) emitText(leading);
          emitText(style.fence);
          walkInlineList(run, linePrefix);
          emitText(style.fence);
          if (trailing) emitText(trailing);
        }
        i = j;
        continue;
      }
      emitUnmarkedInline(first, linePrefix);
      i += 1;
    }
  };

  const walkBlock = (node: MessageDoc, linePrefix: string) => {
    if (node.type === "horizontal_rule") return emitText("---");
    if (node.type === "code_block") {
      const body = (node.content ?? []).map((child) => child.text ?? "").join("");
      if (!body) return;
      const language = typeof node.attrs?.language === "string" ? node.attrs.language : "";
      const fence = "`".repeat(Math.max(3, longestBacktickRun(body) + 1));
      const indentedBody = linePrefix ? body.replaceAll("\n", `\n${linePrefix}`) : body;
      emitText(`${fence}${language}\n${linePrefix}${indentedBody}\n${linePrefix}${fence}`);
      return;
    }
    if (node.type === "paragraph") {
      const rawLevel = typeof node.attrs?.level === "number" ? node.attrs.level : null;
      if (rawLevel !== null) {
        if (!hasAuthoredContent(node)) return;
        const level = Math.max(1, Math.min(6, Math.round(rawLevel)));
        emitText(`${"#".repeat(level)} `);
      }
      walkInlineList(node.content ?? [], linePrefix);
      return;
    }
    walkInlineList([node], linePrefix);
  };

  const rawChildren = (doc.content ?? []).filter(
    (child) => isPlainParagraph(child) || hasAuthoredContent(child),
  );
  const nestedHasContent = (node: NestedNode): boolean => {
    if (node.type === "block") {
      const block = rawChildren[node.index];
      return block ? isPlainParagraph(block) || hasAuthoredContent(block) : false;
    }
    if (node.type === "quote") return node.children.some(nestedHasContent);
    return node.items.some((item) => item.children.some(nestedHasContent));
  };

  const walkNested = (node: NestedNode, linePrefix: string) => {
    if (node.type === "block") {
      const block = rawChildren[node.index];
      if (block) walkBlock(block, linePrefix);
      return;
    }
    if (node.type === "quote") {
      const quotePrefix = `${linePrefix}> `;
      node.children.forEach((child, index) => {
        emitText("> ");
        walkNested(child, quotePrefix);
        if (index < node.children.length - 1) emitText(`\n${linePrefix}>\n${linePrefix}`);
      });
      return;
    }
    node.items.forEach((item, index) => {
      const marker =
        item.marker === "todo"
          ? "- [ ] "
          : item.marker === "done"
            ? "- [x] "
            : node.list.kind === "ordered"
              ? `${node.list.start + index}. `
              : "- ";
      const contPrefix = `${linePrefix}${" ".repeat(marker.length)}`;
      emitText(marker);
      item.children.forEach((child, childIndex) => {
        if (childIndex > 0) {
          emitText(
            child.type === "list" || child.type === "quote"
              ? `\n${contPrefix}`
              : `\n${linePrefix.trimEnd()}\n${contPrefix}`,
          );
        }
        walkNested(child, contPrefix);
      });
      if (index < node.items.length - 1) emitText(`\n${linePrefix}`);
    });
  };

  const tree = nestTree(
    nestNodes(
      rawChildren.map((child) => ({
        type: { name: child.type ?? "" },
        attrs: (child.attrs ?? {}) as NestingAttrs,
      })),
    ),
  ).filter(nestedHasContent);

  tree.forEach((node, index) => {
    walkNested(node, "");
    if (index < tree.length - 1) {
      const next = tree[index + 1];
      const bothPlainParagraphs =
        node.type === "block" &&
        next?.type === "block" &&
        isPlainParagraph(rawChildren[node.index]) &&
        isPlainParagraph(rawChildren[next.index]);
      emitText(bothPlainParagraphs ? "\n" : "\n\n");
    }
  });

  return { text, blocks, references: [...references.values()], activatedSkillSlugs };
}
