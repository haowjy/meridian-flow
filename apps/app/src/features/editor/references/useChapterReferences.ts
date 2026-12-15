import { t } from "@lingui/core/macro";
import { splitDocumentHrefSuffix } from "@meridian/contracts";
import { classifyDocumentKind } from "@meridian/contracts/address";
import type { Editor } from "@tiptap/core";
import { useEffect, useMemo, useState } from "react";

import {
  classifyLinkTarget,
  type LinkRange,
  type LinkResolutionEntry,
  type LinkTarget,
  linkCacheKey,
  linkKeyOfAttrs,
  linkTargetHref,
  linkTargetLabel,
} from "@/core/editor/links";
import { getLinkAnswerCache } from "@/core/editor/links/editor";
import {
  documentLocationLabel,
  isCurrentSpaceDocument,
} from "@/features/editor/surfaces/link/link-location";

export type ChapterReferenceKind = "note" | "doc" | "external" | "missing";

export type ChapterReferenceOccurrence = LinkRange & { text: string };

export type ChapterReferenceItem = {
  key: string;
  ref: string | null;
  href: string;
  target: LinkTarget;
  resolution: LinkResolutionEntry | null;
  kind: ChapterReferenceKind;
  isFolder: boolean;
  title: string;
  subtitle: string | null;
  documentId: string | null;
  occurrenceCount: number;
};

export type ChapterReferencesCounts = {
  all: number;
  notes: number;
  docs: number;
  external: number;
  missing: number;
};

type RawGroupedLink = {
  key: string;
  ref: string | null;
  href: string;
  target: LinkTarget;
  occurrences: ChapterReferenceOccurrence[];
};

const EMPTY_RAW: readonly RawGroupedLink[] = [];

function extractGroupedLinks(editor: Editor): RawGroupedLink[] {
  const linkType = editor.schema.marks.link;
  const refType = editor.schema.nodes.reference;
  if (!linkType && !refType) return [];

  const groups = new Map<string, RawGroupedLink>();
  const order: RawGroupedLink[] = [];

  let activeMarkKey: string | null = null;
  let activeOccurrence: ChapterReferenceOccurrence | null = null;
  let activeEnd = -1;

  const resetActive = () => {
    activeMarkKey = null;
    activeOccurrence = null;
    activeEnd = -1;
  };

  const pushOccurrence = (
    attrs: Record<string, unknown>,
    from: number,
    to: number,
    text: string,
    mergeWithActive: boolean,
  ) => {
    const linkKey = linkKeyOfAttrs(attrs);
    const target = classifyLinkTarget(linkKey.href);
    if (!target) {
      resetActive();
      return;
    }

    const normalizedHref = linkTargetHref(target);
    const key = linkCacheKey({ ref: linkKey.ref, href: normalizedHref });

    if (mergeWithActive && activeMarkKey === key && activeOccurrence && activeEnd === from) {
      activeOccurrence.to = to;
      activeOccurrence.text += text;
      activeEnd = to;
      return;
    }

    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        ref: linkKey.ref,
        href: normalizedHref,
        target,
        occurrences: [],
      };
      groups.set(key, group);
      order.push(group);
    }

    const occurrence: ChapterReferenceOccurrence = { from, to, text };
    group.occurrences.push(occurrence);
    if (mergeWithActive) {
      activeMarkKey = key;
      activeOccurrence = occurrence;
      activeEnd = to;
    } else {
      resetActive();
    }
  };

  editor.state.doc.descendants((node, pos) => {
    if (refType && node.type === refType) {
      pushOccurrence(node.attrs, pos, pos + node.nodeSize, String(node.attrs.label ?? ""), false);
      return false;
    }
    if (!node.isText) {
      resetActive();
      return;
    }
    const mark = linkType ? node.marks.find((candidate) => candidate.type === linkType) : null;
    if (!mark) {
      resetActive();
      return;
    }
    pushOccurrence(mark.attrs, pos, pos + node.nodeSize, node.text ?? "", true);
  });

  return order;
}

function classifyChapterLink(
  target: LinkTarget,
  resolution: LinkResolutionEntry | null,
): ChapterReferenceKind {
  if (target.kind === "external") return "external";
  if (
    resolution?.state === "missing" ||
    resolution?.state === "gone" ||
    resolution?.state === "abandoned"
  )
    return "missing";
  if (resolution?.state === "document") {
    return classifyDocumentKind(resolution.document.path) === "note" ? "note" : "doc";
  }
  if (resolution?.state === "folder") return "doc";

  const written = target.kind === "address" ? target.uri : target.path;
  const { path } = splitDocumentHrefSuffix(written);
  return classifyDocumentKind(path) === "note" ? "note" : "doc";
}

function externalHostSubtitle(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "mailto:") return parsed.pathname || null;
    return parsed.hostname.replace(/^www\./i, "") || null;
  } catch {
    return null;
  }
}

function canonicalReferenceKey(rawKey: string, resolution: LinkResolutionEntry | null): string {
  if (resolution?.state === "document") return `doc:${resolution.document.documentId}`;
  if (resolution?.state === "folder") return `folder:${resolution.folder.folderId}`;
  return rawKey;
}

export function findReferenceOccurrences(
  editor: Editor,
  canonicalKey: string,
): readonly LinkRange[] {
  if (editor.isDestroyed) return [];
  const cache = getLinkAnswerCache(editor);
  const grouped = extractGroupedLinks(editor);
  const matches: LinkRange[] = [];
  for (const raw of grouped) {
    const resolution = cache?.read({ ref: raw.ref, href: raw.href }) ?? null;
    if (canonicalReferenceKey(raw.key, resolution) === canonicalKey) {
      matches.push(...raw.occurrences);
    }
  }
  return matches.sort((a, b) => a.from - b.from);
}

function sameRawLinksSignature(
  left: readonly RawGroupedLink[],
  right: readonly RawGroupedLink[],
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    const a = left[i];
    const b = right[i];
    if (!a || !b) return false;
    if (
      a.key !== b.key ||
      a.ref !== b.ref ||
      a.href !== b.href ||
      a.occurrences.length !== b.occurrences.length ||
      a.occurrences[0]?.text !== b.occurrences[0]?.text
    ) {
      return false;
    }
  }
  return true;
}

export function useChapterReferences(
  editor: Editor | null,
  active: boolean,
): { references: readonly ChapterReferenceItem[]; counts: ChapterReferencesCounts } {
  const [rawLinks, setRawLinks] = useState<readonly RawGroupedLink[]>(EMPTY_RAW);

  useEffect(() => {
    if (!editor || editor.isDestroyed || !active) {
      setRawLinks(EMPTY_RAW);
      return;
    }

    const sync = () => {
      if (editor.isDestroyed) return;
      const next = extractGroupedLinks(editor);
      setRawLinks((prev) => (sameRawLinksSignature(prev, next) ? prev : next));
    };

    sync();
    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged) sync();
    };
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor, active]);

  const cache = useMemo(() => getLinkAnswerCache(editor), [editor]);
  const [resolutionTick, setResolutionTick] = useState(0);

  useEffect(() => {
    if (!cache || !active) return;
    return cache.subscribe(() => setResolutionTick((tick) => tick + 1));
  }, [cache, active]);

  return useMemo(() => {
    void resolutionTick;
    const counts: ChapterReferencesCounts = { all: 0, notes: 0, docs: 0, external: 0, missing: 0 };
    const byTarget = new Map<string, ChapterReferenceItem>();
    const links: ChapterReferenceItem[] = [];

    for (const item of rawLinks) {
      const resolution = cache?.read({ ref: item.ref, href: item.href }) ?? null;
      const canonicalKey = canonicalReferenceKey(item.key, resolution);

      const existing = byTarget.get(canonicalKey);
      if (existing) {
        existing.occurrenceCount += item.occurrences.length;
        continue;
      }

      const kind = classifyChapterLink(item.target, resolution);
      counts.all += 1;
      if (kind === "note") counts.notes += 1;
      else if (kind === "doc") counts.docs += 1;
      else if (kind === "external") counts.external += 1;
      else counts.missing += 1;

      const isDocument = resolution?.state === "document";
      const isFolder = resolution?.state === "folder";

      const title = isDocument
        ? resolution.document.title
        : isFolder
          ? resolution.folder.title
          : item.target.kind === "external"
            ? item.occurrences[0]?.text.trim() || linkTargetLabel(item.target)
            : linkTargetLabel(item.target);

      const isCrossSpace = isDocument && !isCurrentSpaceDocument(resolution.document);

      const subtitle = isDocument
        ? isCrossSpace
          ? documentLocationLabel(resolution.document)
          : null
        : resolution?.state === "missing"
          ? t`Doesn't exist yet`
          : resolution?.state === "gone"
            ? t`No longer available`
            : resolution?.state === "abandoned"
              ? t`Never arrived`
              : resolution?.state === "uploading"
                ? t`Uploading`
                : item.target.kind === "external"
                  ? externalHostSubtitle(item.target.url)
                  : null;

      const entry: ChapterReferenceItem = {
        key: canonicalKey,
        ref: item.ref,
        href: item.href,
        target: item.target,
        resolution,
        kind,
        isFolder,
        title,
        subtitle,
        documentId: isDocument ? resolution.document.documentId : null,
        occurrenceCount: item.occurrences.length,
      };
      byTarget.set(canonicalKey, entry);
      links.push(entry);
    }

    // Disambiguate same-Space rows only when two references share the exact same title.
    const titleCounts = new Map<string, number>();
    for (const refItem of links) {
      titleCounts.set(refItem.title, (titleCounts.get(refItem.title) ?? 0) + 1);
    }
    for (const refItem of links) {
      if (
        !refItem.subtitle &&
        (titleCounts.get(refItem.title) ?? 0) > 1 &&
        refItem.resolution?.state === "document"
      ) {
        refItem.subtitle = documentLocationLabel(refItem.resolution.document) || null;
      }
    }

    return { references: links, counts };
  }, [rawLinks, cache, resolutionTick]);
}
