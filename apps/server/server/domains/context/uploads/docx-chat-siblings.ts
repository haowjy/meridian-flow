import { uuidV5 } from "../../../shared/model-edit-ids.js";
import type { DocxComment } from "../../file-intake/index.js";

const DOCX_SIBLING_NAMESPACE = "4d2d9c6e-8b5a-4f1e-9a3c-7e2b6d8f1c4a";

export type DocxSiblingKind = "md" | "comments" | { image: number };

function siblingSuffix(kind: DocxSiblingKind): string {
  if (kind === "md") return "md";
  if (kind === "comments") return "comments";
  return `image:${kind.image}`;
}

export function docxSiblingIntakeId(primaryIntakeId: string, kind: DocxSiblingKind): string {
  return `${primaryIntakeId}:${siblingSuffix(kind)}`;
}

export function docxSiblingDocumentId(primaryDocumentId: string, kind: DocxSiblingKind): string {
  return uuidV5(DOCX_SIBLING_NAMESPACE, `${primaryDocumentId}:${siblingSuffix(kind)}`);
}

function formatLinkDestination(href: string): string {
  return /[\s()]/.test(href) ? `<${href}>` : href;
}

export function rewriteDocxImageLinks(
  markdown: string,
  renames: ReadonlyMap<string, string>,
): string {
  if (renames.size === 0) return markdown;
  let updated = markdown;
  for (const [original, allocated] of renames) {
    if (original === allocated) continue;
    const fromDest = formatLinkDestination(original);
    const toDest = formatLinkDestination(allocated);
    updated = updated.replaceAll(`](${fromDest})`, `](${toDest})`);
  }
  return updated;
}

export function formatDocxChatMarkdown(input: {
  primaryFilename: string;
  markdownAccepted: string;
  hasTrackedChanges: boolean;
  imageRenames: ReadonlyMap<string, string>;
}): string {
  const body = rewriteDocxImageLinks(input.markdownAccepted, input.imageRenames);
  if (!input.hasTrackedChanges) return body;
  const note = `> Note: Tracked changes from ${input.primaryFilename} were accepted in this copy. The original .docx is attached beside it.`;
  return body.length > 0 ? `${note}\n\n${body}` : note;
}

function formatCommentDate(date: string | null): string | null {
  if (!date) return null;
  const trimmed = date.trim();
  if (!trimmed) return null;
  const isoDay = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return isoDay ? (isoDay[1] ?? trimmed) : trimmed;
}

function quoteLines(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");
}

export function formatDocxCommentsMarkdown(
  primaryFilename: string,
  comments: readonly DocxComment[],
): string {
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const roots: DocxComment[] = [];
  const repliesByParent = new Map<string, DocxComment[]>();

  for (const comment of comments) {
    if (comment.parentId && byId.has(comment.parentId)) {
      const list = repliesByParent.get(comment.parentId) ?? [];
      list.push(comment);
      repliesByParent.set(comment.parentId, list);
    } else {
      roots.push(comment);
    }
  }

  const sections: string[] = [`# Comments on ${primaryFilename}`];

  for (const [index, root] of roots.entries()) {
    const author = root.author.trim() || "Unknown";
    const date = formatCommentDate(root.date);
    const datePart = date ? ` (${date})` : "";
    const resolvedPart = root.resolved ? " [Resolved]" : "";
    const lines: string[] = [`## ${index + 1}. ${author}${datePart}${resolvedPart}`];

    const anchor = root.anchors.accepted ?? root.anchors.original;
    const quote = anchor?.quote.trim();
    if (quote) {
      const deletedNote = root.onDeletedText ? " *(on deleted text)*" : "";
      lines.push("", `${quoteLines(quote)}${deletedNote}`);
    }

    const body = root.body.trim();
    if (body) {
      lines.push("", body);
    }

    const replies = repliesByParent.get(root.id) ?? [];
    if (replies.length > 0) {
      lines.push("");
      for (const reply of replies) {
        const replyAuthor = reply.author.trim() || "Unknown";
        const replyDate = formatCommentDate(reply.date);
        const replyDatePart = replyDate ? ` (${replyDate})` : "";
        const replyBody = reply.body.trim().replace(/\n+/g, " ");
        lines.push(`- **${replyAuthor}**${replyDatePart}: ${replyBody}`);
      }
    }

    sections.push(lines.join("\n"));
  }

  return sections.join("\n\n");
}
