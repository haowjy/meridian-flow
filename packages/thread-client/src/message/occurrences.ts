import { resolveDocumentHref, spellDocumentHref, storedHref } from "@meridian/contracts";
import type {
  FoldedOccurrence,
  ReferenceOccurrence,
  SkillOccurrence,
} from "@meridian/contracts/protocol";
import { formatMarkdownLink } from "@meridian/markup/links";
import type {
  MessageFolded,
  MessageFoldedNode,
  MessageReferenceAttrs,
  MessageReferenceNode,
  MessageSkill,
  ParsedReferenceNode,
  ReferenceNodeInput,
} from "./types";

export function referenceNodeAttrs(reference: ReferenceNodeInput): MessageReferenceAttrs {
  return {
    href: storedHref({ kind: reference.kind, uri: reference.uri }, ""),
    ref:
      reference.kind === "folder" ? `folder:${reference.folderId}` : `doc:${reference.documentId}`,
    title: null,
    label: reference.label,
  };
}

export function referenceNode(reference: ReferenceNodeInput): MessageReferenceNode {
  return { type: "reference", attrs: referenceNodeAttrs(reference) };
}

export function parseReferenceNodeAttrs(
  attrs: Record<string, unknown> | undefined,
): ParsedReferenceNode | null {
  if (!attrs) return null;
  const href = typeof attrs.href === "string" ? attrs.href : "";
  const rawRef = typeof attrs.ref === "string" ? attrs.ref : "";
  const resolved = href ? resolveDocumentHref(href, "/") : null;
  if (!rawRef || !resolved) return null;
  const label = typeof attrs.label === "string" && attrs.label ? attrs.label : resolved.uri;
  if (rawRef.startsWith("folder:")) {
    const folderId = rawRef.slice("folder:".length);
    if (!folderId) return null;
    return {
      kind: "folder",
      folderId,
      uri: resolved.uri,
      label,
    };
  }
  if (rawRef.startsWith("doc:")) {
    const documentId = rawRef.slice("doc:".length);
    if (!documentId) return null;
    return {
      kind: "document",
      documentId,
      uri: resolved.uri,
      label,
    };
  }
  return null;
}

type SpelledReference = { kind: "document" | "folder"; uri: string; label: string };

export function referenceSpelling(value: SpelledReference): string {
  return formatMarkdownLink(
    value.label,
    spellDocumentHref(null, { kind: value.kind, uri: value.uri }),
  );
}

/** The spelling of a reference inside a pipe table cell, where `|` splits columns. */
export function referencePipeSpelling(
  value: SpelledReference,
  options: { code?: boolean } = {},
): string {
  const href = spellDocumentHref(null, { kind: value.kind, uri: value.uri }).replaceAll("|", "%7C");
  if (!options.code) {
    return formatMarkdownLink(value.label, href).replaceAll("|", "\\|");
  }
  const label = value.label.replaceAll("|", "\\|");
  let maxRun = 0;
  for (const match of label.matchAll(/`+/g)) {
    if (match[0].length > maxRun) maxRun = match[0].length;
  }
  const fence = "`".repeat(maxRun + 1);
  const pad =
    label.startsWith("`") ||
    label.endsWith("`") ||
    (label.startsWith(" ") && label.endsWith(" ") && label.trim().length > 0)
      ? " "
      : "";
  const formattedHref = /[\s()<>]/.test(href) ? `<${href}>` : href;
  return `[${fence}${pad}${label}${pad}${fence}](${formattedHref})`;
}

/** The spelling of a reference inside an HTML table cell. */
export function referenceHtmlSpelling(
  value: SpelledReference,
  options: { code?: boolean } = {},
): string {
  const href = spellDocumentHref(null, { kind: value.kind, uri: value.uri });
  const label = escapeHtmlText(value.label);
  return `<a href="${escapeHtmlText(href).replaceAll('"', "&quot;")}">${options.code ? `<code>${label}</code>` : label}</a>`;
}

function escapeHtmlText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function referenceOccurrence(value: ParsedReferenceNode): ReferenceOccurrence {
  return value.kind === "document"
    ? {
        type: "reference",
        kind: "document",
        text: referenceSpelling(value),
        documentId: value.documentId,
        uri: value.uri,
      }
    : {
        type: "reference",
        kind: "folder",
        text: referenceSpelling(value),
        folderId: value.folderId,
        uri: value.uri,
      };
}

export function skillOccurrence(skill: MessageSkill): SkillOccurrence {
  return {
    type: "skill",
    text: `/${skill.slug}`,
    slug: skill.slug,
    name: skill.name,
    description: skill.description,
  };
}

export function foldedNode(folded: MessageFolded): MessageFoldedNode {
  return {
    type: "composerFolded",
    attrs: { summary: folded.summary, text: folded.text },
  };
}

export function foldedOccurrence(folded: MessageFolded): FoldedOccurrence {
  return {
    type: "folded",
    summary: folded.summary,
    text: folded.text,
  };
}
