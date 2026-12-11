import { parseToolAddress } from "@meridian/contracts/address";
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

function formatMarkedText(raw: string, marks?: readonly MessageMark[]): string {
  if (!raw || !marks?.length) return raw;
  const codeMark = marks.some((mark) => mark.type === "code");
  let formatted: string;
  if (codeMark) {
    const fence = "`".repeat(longestBacktickRun(raw) + 1);
    const padded = raw.startsWith("`") || raw.endsWith("`") ? ` ${raw} ` : raw;
    formatted = `${fence}${padded}${fence}`;
  } else {
    const leading = raw.match(/^\s*/)?.[0] ?? "";
    const trailing = raw.match(/\s*$/)?.[0] ?? "";
    const core = raw.slice(leading.length, raw.length - trailing.length);
    if (!core) return raw;
    formatted = core;
    for (const mark of marks) {
      if (mark.type === "strong") formatted = `**${formatted}**`;
      else if (mark.type === "em") formatted = `*${formatted}*`;
      else if (mark.type === "strike") formatted = `~~${formatted}~~`;
    }
    formatted = `${leading}${formatted}${trailing}`;
  }
  const linkMark = marks.find((mark) => mark.type === "link");
  const href = typeof linkMark?.attrs?.href === "string" ? linkMark.attrs.href : null;
  if (href) return `[${formatted}](${href})`;
  return formatted;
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

  const walkInline = (node: MessageDoc, linePrefix: string) => {
    if (node.type === "text") return emitText(formatMarkedText(node.text ?? "", node.marks));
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
      const isUpload = parseToolAddress(value.uri)?.mount.kind === "uploads";
      const proposed: SubmittedReference = isUpload
        ? {
            kind: "document",
            documentId: value.documentId,
            uri: value.uri,
            purpose: "upload",
            intakeId: value.documentId,
          }
        : {
            kind: "document",
            documentId: value.documentId,
            uri: value.uri,
            purpose: "reference",
          };
      const previous = references.get(key);
      if (!previous || (proposed.kind === "document" && proposed.purpose === "upload"))
        references.set(key, proposed);
      return;
    }
    for (const child of node.content ?? []) walkInline(child, linePrefix);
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
      for (const child of node.content ?? []) walkInline(child, linePrefix);
      return;
    }
    walkInline(node, linePrefix);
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
