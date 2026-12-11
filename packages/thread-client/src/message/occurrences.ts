import { resolveDocumentHref, spellDocumentHref, storedHref } from "@meridian/contracts";
import type { ReferenceOccurrence, SkillOccurrence } from "@meridian/contracts/protocol";
import { classifyFiletype } from "@meridian/contracts/protocol";
import { formatMarkdownLink } from "@meridian/markup/links";
import type {
  MessageReference,
  MessageReferenceAttrs,
  MessageReferenceNode,
  MessageSkill,
} from "./types";

export function imageCapable(fileType: string | null | undefined): boolean {
  const classification = classifyFiletype(fileType);
  return classification.kind === "binary" && classification.fileType === "image";
}

export function referenceNodeAttrs(reference: MessageReference): MessageReferenceAttrs {
  return {
    href: storedHref({ kind: reference.kind, uri: reference.uri }, ""),
    ref:
      reference.kind === "folder" ? `folder:${reference.folderId}` : `doc:${reference.documentId}`,
    title: null,
    label: reference.displayText ?? reference.label,
    imageCapable: reference.kind === "document" ? reference.imageCapable : false,
    uploadIntakeId: reference.kind === "document" ? (reference.upload?.intakeId ?? null) : null,
  };
}

export function referenceNode(reference: MessageReference): MessageReferenceNode {
  return { type: "reference", attrs: referenceNodeAttrs(reference) };
}

export function messageReferenceFromNodeAttrs(
  attrs: Record<string, unknown> | undefined,
): MessageReference | null {
  if (!attrs) return null;
  const href = typeof attrs.href === "string" ? attrs.href : "";
  const rawRef = typeof attrs.ref === "string" ? attrs.ref : "";
  const resolved = href ? resolveDocumentHref(href, null) : null;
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
    const uploadIntakeId =
      typeof attrs.uploadIntakeId === "string" && attrs.uploadIntakeId
        ? attrs.uploadIntakeId
        : null;
    return {
      kind: "document",
      documentId,
      uri: resolved.uri,
      label,
      imageCapable: Boolean(attrs.imageCapable),
      upload: uploadIntakeId ? { intakeId: uploadIntakeId } : null,
    };
  }
  return null;
}

export function referenceSpelling(value: MessageReference): string {
  return formatMarkdownLink(
    value.displayText ?? value.label,
    spellDocumentHref(null, { kind: value.kind, uri: value.uri }),
  );
}

export function referenceOccurrence(value: MessageReference): ReferenceOccurrence {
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
