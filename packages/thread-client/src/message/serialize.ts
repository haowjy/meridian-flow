import type { SubmittedReference, UserMessageBlock } from "@meridian/contracts/protocol";
import { formatMarkdownLink } from "@meridian/markup/links";
import { messageReferenceFromNodeAttrs, referenceOccurrence, skillOccurrence } from "./occurrences";
import type { MessageDoc, MessageMark, MessageReference, SerializedMessage } from "./types";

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
  if (
    node.type === "reference" ||
    node.type === "composerReference" ||
    node.type === "composerSkill"
  )
    return true;
  if (node.type === "horizontalRule") return true;
  return (node.content ?? []).some(hasAuthoredContent);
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
      if (mark.type === "bold") formatted = `**${formatted}**`;
      else if (mark.type === "italic") formatted = `*${formatted}*`;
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
  options: { onReference?: (reference: MessageReference) => void } = {},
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
  const walk = (node: MessageDoc, linePrefix = "") => {
    if (node.type === "text") return emitText(formatMarkedText(node.text ?? "", node.marks));
    if (node.type === "hardBreak") return emitText(`\n${linePrefix}`);
    if (node.type === "horizontalRule") return emitText("---");
    if (node.type === "heading") {
      if (!hasAuthoredContent(node)) return;
      const rawLevel = typeof node.attrs?.level === "number" ? node.attrs.level : 1;
      const level = Math.max(1, Math.min(6, Math.round(rawLevel)));
      emitText(`${"#".repeat(level)} `);
      for (const child of node.content ?? []) walk(child, linePrefix);
      return;
    }
    if (node.type === "codeBlock") {
      const body = (node.content ?? []).map((child) => child.text ?? "").join("");
      if (!body) return;
      const language = typeof node.attrs?.language === "string" ? node.attrs.language : "";
      const fence = "`".repeat(Math.max(3, longestBacktickRun(body) + 1));
      const indentedBody = linePrefix ? body.replaceAll("\n", `\n${linePrefix}`) : body;
      emitText(`${fence}${language}\n${linePrefix}${indentedBody}\n${linePrefix}${fence}`);
      return;
    }
    if (node.type === "blockquote") {
      if (!hasAuthoredContent(node)) return;
      const children = node.content ?? [];
      const quotePrefix = `${linePrefix}> `;
      children.forEach((child, index) => {
        emitText("> ");
        walk(child, quotePrefix);
        if (index < children.length - 1) emitText(`\n${linePrefix}>\n${linePrefix}`);
      });
      return;
    }
    if (node.type === "bulletList" || node.type === "orderedList") {
      if (!hasAuthoredContent(node)) return;
      const start =
        node.type === "orderedList" && typeof node.attrs?.start === "number" ? node.attrs.start : 1;
      const items = node.content ?? [];
      items.forEach((item, index) => {
        const marker = node.type === "orderedList" ? `${start + index}. ` : "- ";
        const contPrefix = `${linePrefix}${" ".repeat(marker.length)}`;
        emitText(marker);
        const itemChildren = item.content ?? [];
        itemChildren.forEach((child, childIndex) => {
          if (childIndex > 0) emitText(`\n${linePrefix.trimEnd()}\n${contPrefix}`);
          walk(child, contPrefix);
        });
        if (index < items.length - 1) emitText(`\n${linePrefix}`);
      });
      return;
    }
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
    if (node.type === "reference" || node.type === "composerReference") {
      const value =
        node.type === "reference"
          ? messageReferenceFromNodeAttrs(node.attrs)
          : (node.attrs?.reference as MessageReference | undefined);
      if (!value) {
        const href = typeof node.attrs?.href === "string" ? node.attrs.href : "";
        const label = typeof node.attrs?.label === "string" ? node.attrs.label : "";
        if (href) emitText(formatMarkdownLink(label || href, href));
        else if (label) emitText(label);
        return;
      }
      options.onReference?.(value);
      const occurrence = referenceOccurrence(value);
      blocks.push(occurrence);
      text += occurrence.text;
      if (value.kind === "folder") {
        const key = `folder:${value.folderId}\0${value.uri}`;
        references.set(key, { kind: "folder", folderId: value.folderId, uri: value.uri });
        return;
      }
      if (value.imageCapable)
        blocks.push({ type: "image", documentId: value.documentId, uri: value.uri });
      const key = `document:${value.documentId}\0${value.uri}`;
      const proposed: SubmittedReference = value.upload
        ? {
            kind: "document",
            documentId: value.documentId,
            uri: value.uri,
            purpose: "upload",
            intakeId: value.upload.intakeId,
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
    const children =
      node.type === "doc"
        ? (node.content ?? []).filter(
            (child) => child.type === "paragraph" || hasAuthoredContent(child),
          )
        : (node.content ?? []);
    children.forEach((child, index) => {
      walk(child, linePrefix);
      if (node.type === "doc" && index < children.length - 1) {
        const next = children[index + 1];
        const bothParagraphs = child.type === "paragraph" && next?.type === "paragraph";
        emitText(bothParagraphs ? "\n" : "\n\n");
      }
    });
  };
  walk(doc);
  return { text, blocks, references: [...references.values()], activatedSkillSlugs };
}
