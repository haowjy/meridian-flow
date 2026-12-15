import { createHash } from "node:crypto";
import { type PassageQuote, passageQuote } from "@meridian/markup/comments";
import { type Unzipped, unzipSync } from "fflate";
import { CONVERSION_LIMITS, ConversionRefused } from "../text/limits.js";
import {
  extractRunProps,
  type NumberingMap,
  parseComments,
  parseCoreModifiedAt,
  parseNumbering,
  parseRelationships,
  parseStyles,
  type Relationship,
  type ResolvedStyle,
  type RunStyleProps,
  resolveWordTarget,
} from "./parts.js";
import type { ConvertDocxOptions, ConvertedDocx, DocxComment, ExtractedImage } from "./types.js";
import { attr, childElements, findDescendant, firstChild, localNameOf, parseXml } from "./xml.js";

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  emf: "image/x-emf",
  wmf: "image/x-wmf",
  avif: "image/avif",
};

const NORMALIZED_EXT: Record<string, string> = {
  jpeg: "jpg",
  tif: "tiff",
};

type InlineToken =
  | {
      kind: "text";
      text: string;
      bold: boolean;
      italic: boolean;
      strike: boolean;
      code: boolean;
      href: string | null;
    }
  | { kind: "break" }
  | { kind: "image"; alt: string; src: string };

interface AnchorPoint {
  blockIndex: number;
  offset: number;
}

interface CommentRangeState {
  start: AnchorPoint | null;
  end: AnchorPoint | null;
}

interface ParagraphMeta {
  headingLevel: number | null;
  isQuote: boolean;
  list: { numId: string; ordered: boolean; ilvl: number; number: number } | null;
  hasBottomBorder: boolean;
}

interface RenderedBlock {
  kind: "paragraph" | "heading" | "blockquote" | "list" | "table" | "hr" | "image";
  markdown: string;
  listKey?: string;
}

interface RevisionTracking {
  insertions: number;
  deletions: number;
  authors: Set<string>;
}

interface CommentExposure {
  sawNormal: boolean;
  sawDeleted: boolean;
  sawInserted: boolean;
}

function escapeInlineMarkdown(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\*/g, "\\*")
    .replace(/`/g, "\\`")
    .replace(/~/g, "\\~")
    .replace(/(?<!\w)_|_(?!\w)/g, "\\_")
    .replace(/<(?=[a-zA-Z/!?])/g, "\\<");
}

function escapeParagraphStart(md: string): string {
  if (/^\s*(?:-{3,}|={3,})\s*$/.test(md)) {
    return md.replace(/^(\s*)([-=])/, "$1\\$2");
  }
  return md
    .replace(/^(\s*)(#{1,6})(?=\s|$)/, "$1\\$2")
    .replace(/^(\s*)>/, "$1\\>")
    .replace(/^(\s*)([-+])(?=\s)/, "$1\\$2")
    .replace(/^(\s*)(\d+)([.)])(?=\s)/, "$1$2\\$3");
}

function formatCodeSpan(raw: string): string {
  let maxTicks = 0;
  for (const match of raw.matchAll(/`+/g)) {
    if (match[0].length > maxTicks) maxTicks = match[0].length;
  }
  const fence = "`".repeat(maxTicks + 1);
  const needsPad =
    raw.startsWith("`") ||
    raw.endsWith("`") ||
    (raw.startsWith(" ") && raw.endsWith(" ") && raw.trim().length > 0);
  return needsPad ? `${fence} ${raw} ${fence}` : `${fence}${raw}${fence}`;
}

function formatLinkDestination(href: string): string {
  return /[\s()]/.test(href) ? `<${href}>` : href;
}

function formatInlineTokens(tokens: readonly InlineToken[], escapeText: boolean): string {
  // Merge adjacent text runs with identical marks so Word run splits don't fragment emphasis.
  const merged: InlineToken[] = [];
  for (const token of tokens) {
    const prev = merged.at(-1);
    if (
      token.kind === "text" &&
      prev?.kind === "text" &&
      prev.bold === token.bold &&
      prev.italic === token.italic &&
      prev.strike === token.strike &&
      prev.code === token.code &&
      prev.href === token.href
    ) {
      prev.text += token.text;
    } else {
      merged.push(token.kind === "text" ? { ...token } : token);
    }
  }

  const parts: string[] = [];
  for (const token of merged) {
    if (token.kind === "break") {
      parts.push("  \n");
      continue;
    }
    if (token.kind === "image") {
      const safeAlt = token.alt.replace(/\]/g, "\\]");
      parts.push(`![${safeAlt}](${formatLinkDestination(token.src)})`);
      continue;
    }

    const hasMark = token.bold || token.italic || token.strike || token.code || token.href !== null;
    if (!hasMark) {
      parts.push(escapeText ? escapeInlineMarkdown(token.text) : token.text);
      continue;
    }

    const leadMatch = /^\s*/.exec(token.text);
    const trailMatch = /\s*$/.exec(token.text);
    const lead = leadMatch ? leadMatch[0] : "";
    const trail = trailMatch ? trailMatch[0] : "";
    const core = token.text.slice(lead.length, token.text.length - trail.length);
    if (!core) {
      parts.push(token.text);
      continue;
    }

    let formatted = token.code
      ? formatCodeSpan(core)
      : escapeText
        ? escapeInlineMarkdown(core)
        : core;
    if (token.strike) formatted = `~~${formatted}~~`;
    if (token.bold && token.italic) {
      formatted = `***${formatted}***`;
    } else if (token.bold) {
      formatted = `**${formatted}**`;
    } else if (token.italic) {
      formatted = `*${formatted}*`;
    }
    if (token.href) {
      formatted = `[${formatted}](${formatLinkDestination(token.href)})`;
    }
    parts.push(`${lead}${formatted}${trail}`);
  }

  return parts.join("");
}

function encodeImagePath(imageFolder: string, name: string): string {
  if (!imageFolder) return name;
  const leading = imageFolder.startsWith("/") ? "/" : "";
  const encodedFolder = imageFolder
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return encodedFolder ? `${leading}${encodedFolder}/${name}` : `${leading}${name}`;
}

class ViewBuffer {
  readonly blocks: RenderedBlock[] = [];
  readonly plainBlocks: string[] = [];
  readonly commentRanges = new Map<string, CommentRangeState>();

  private tokens: InlineToken[] = [];
  private plain = "";
  private meta: ParagraphMeta | null = null;
  private mergeNext = false;

  beginParagraph(meta: ParagraphMeta): void {
    if (this.mergeNext && this.meta !== null) {
      this.mergeNext = false;
      return;
    }
    this.tokens = [];
    this.plain = "";
    this.meta = meta;
    this.mergeNext = false;
  }

  markCommentStart(id: string): void {
    let range = this.commentRanges.get(id);
    if (!range) {
      range = { start: null, end: null };
      this.commentRanges.set(id, range);
    }
    if (!range.start) {
      range.start = { blockIndex: this.plainBlocks.length, offset: this.plain.length };
    }
  }

  markCommentEnd(id: string): void {
    let range = this.commentRanges.get(id);
    if (!range) {
      range = { start: null, end: null };
      this.commentRanges.set(id, range);
    }
    range.end = { blockIndex: this.plainBlocks.length, offset: this.plain.length };
  }

  pushText(
    text: string,
    marks: { bold: boolean; italic: boolean; strike: boolean; code: boolean; href: string | null },
  ): void {
    if (!text) return;
    this.tokens.push({ kind: "text", text, ...marks });
    this.plain += text;
  }

  pushBreak(): void {
    this.tokens.push({ kind: "break" });
    this.plain += "\n";
  }

  pushImage(alt: string, src: string): void {
    this.tokens.push({ kind: "image", alt, src });
  }

  endParagraph(mergeWithNext: boolean): void {
    if (mergeWithNext) {
      this.mergeNext = true;
      return;
    }
    this.flushParagraph();
  }

  flushParagraph(): void {
    const meta = this.meta;
    if (!meta) return;
    const tokens = this.tokens;
    const plain = this.plain;
    this.tokens = [];
    this.plain = "";
    this.meta = null;
    this.mergeNext = false;

    const hasImages = tokens.some((t) => t.kind === "image");
    const hasText = plain.length > 0;

    if (!hasText && !hasImages) {
      if (meta.hasBottomBorder) {
        this.blocks.push({ kind: "hr", markdown: "---" });
      }
      return;
    }

    const inlineMd = formatInlineTokens(tokens, true);

    if (!hasText && hasImages) {
      this.blocks.push({ kind: "image", markdown: inlineMd.trim() });
      return;
    }

    this.plainBlocks.push(plain);

    if (meta.headingLevel !== null) {
      const headingText = inlineMd.replace(/\s*\n\s*/g, " ").trim();
      this.blocks.push({
        kind: "heading",
        markdown: `${"#".repeat(meta.headingLevel)} ${headingText}`,
      });
      return;
    }

    if (meta.isQuote) {
      const quoted = inlineMd
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
      this.blocks.push({ kind: "blockquote", markdown: quoted });
      return;
    }

    if (meta.list) {
      const indent = "   ".repeat(meta.list.ilvl);
      const marker = meta.list.ordered ? `${meta.list.number}. ` : "- ";
      const continuation = `${indent}${" ".repeat(marker.length)}`;
      const lines = inlineMd.split("\n");
      const formatted = lines
        .map((line, idx) => (idx === 0 ? `${indent}${marker}${line}` : `${continuation}${line}`))
        .join("\n");
      this.blocks.push({ kind: "list", markdown: formatted, listKey: meta.list.numId });
      return;
    }

    this.blocks.push({ kind: "paragraph", markdown: escapeParagraphStart(inlineMd) });
  }

  pushTable(markdown: string, cells: readonly ViewBuffer[]): void {
    this.flushParagraph();
    if (markdown) {
      this.blocks.push({ kind: "table", markdown });
    }
    for (const cell of cells) {
      const base = this.plainBlocks.length;
      const shift = (point: AnchorPoint | null) =>
        point && { blockIndex: point.blockIndex + base, offset: point.offset };
      for (const [id, range] of cell.commentRanges) {
        let own = this.commentRanges.get(id);
        if (!own) {
          own = { start: null, end: null };
          this.commentRanges.set(id, own);
        }
        if (!own.start) own.start = shift(range.start);
        if (range.end) own.end = shift(range.end);
      }
      this.plainBlocks.push(...cell.plainBlocks);
    }
  }

  toMarkdown(): string {
    this.flushParagraph();
    const out: string[] = [];
    for (let i = 0; i < this.blocks.length; i++) {
      const block = this.blocks[i];
      if (!block) continue;
      if (i > 0) {
        const prev = this.blocks[i - 1];
        const tightList =
          prev?.kind === "list" && block.kind === "list" && prev.listKey === block.listKey;
        out.push(tightList ? "\n" : "\n\n");
      }
      out.push(block.markdown);
    }
    return out.join("");
  }

  computeAnchor(commentId: string): PassageQuote | undefined {
    const range = this.commentRanges.get(commentId);
    if (!range?.start || !range.end || this.plainBlocks.length === 0) return undefined;

    const fullText = this.plainBlocks.join("\n\n");
    const blockStarts: number[] = [];
    let cursor = 0;
    for (const block of this.plainBlocks) {
      blockStarts.push(cursor);
      cursor += block.length + 2;
    }

    const resolvePoint = (pt: AnchorPoint, isEnd: boolean): number => {
      if (pt.blockIndex < this.plainBlocks.length) {
        const start = blockStarts[pt.blockIndex] ?? 0;
        const maxLen = this.plainBlocks[pt.blockIndex]?.length ?? 0;
        return start + Math.min(pt.offset, maxLen);
      }
      if (isEnd && this.plainBlocks.length > 0) {
        const lastIdx = this.plainBlocks.length - 1;
        return (blockStarts[lastIdx] ?? 0) + (this.plainBlocks[lastIdx]?.length ?? 0);
      }
      return fullText.length;
    };

    const startOffset = resolvePoint(range.start, false);
    const endOffset = resolvePoint(range.end, true);
    if (endOffset <= startOffset) return undefined;

    const passage = fullText.slice(startOffset, endOffset);
    if (!passage) return undefined;

    return passageQuote(
      passage,
      { line: fullText, from: startOffset },
      { line: fullText, to: endOffset },
    );
  }
}

class ListCounter {
  private readonly counts = new Map<string, Map<number, number>>();

  next(numId: string, ilvl: number, start: number): number {
    let levels = this.counts.get(numId);
    if (!levels) {
      levels = new Map();
      this.counts.set(numId, levels);
    }
    for (const existingLevel of [...levels.keys()]) {
      if (existingLevel > ilvl) levels.delete(existingLevel);
    }
    const prev = levels.get(ilvl);
    const current = prev === undefined ? start : prev + 1;
    levels.set(ilvl, current);
    return current;
  }
}

function hasBottomBorder(pPr: Element | null): boolean {
  if (!pPr) return false;
  const pBdr = firstChild(pPr, "pBdr");
  if (!pBdr) return false;
  const bottom = firstChild(pBdr, "bottom");
  if (!bottom) return false;
  const val = attr(bottom, "val")?.toLowerCase();
  return val !== undefined && val !== null && val !== "none" && val !== "nil";
}

function paragraphMetaOf(
  pPr: Element | null,
  styles: ReadonlyMap<string, ResolvedStyle>,
  numbering: NumberingMap,
  listCounter: ListCounter,
): {
  meta: ParagraphMeta;
  styleRun: RunStyleProps;
  delBreak: Element | null;
  insBreak: Element | null;
} {
  const pStyleEl = pPr ? firstChild(pPr, "pStyle") : null;
  const styleId = pStyleEl ? attr(pStyleEl, "val") : null;
  const style = styleId ? styles.get(styleId) : undefined;

  const outlineEl = pPr ? firstChild(pPr, "outlineLvl") : null;
  const outlineVal = outlineEl ? Number(attr(outlineEl, "val")) : Number.NaN;
  const directHeading =
    Number.isInteger(outlineVal) && outlineVal >= 0 && outlineVal <= 5 ? outlineVal + 1 : null;
  const headingLevel = directHeading ?? style?.headingLevel ?? null;
  const isQuote = style?.isQuote ?? false;

  const numPr = pPr ? firstChild(pPr, "numPr") : null;
  const numIdEl = numPr ? firstChild(numPr, "numId") : null;
  const ilvlEl = numPr ? firstChild(numPr, "ilvl") : null;
  const numId = (numIdEl ? attr(numIdEl, "val") : null) ?? style?.numId ?? null;
  const ilvlRaw = ilvlEl ? Number(attr(ilvlEl, "val")) : Number.NaN;
  const ilvl = Number.isInteger(ilvlRaw) && ilvlRaw >= 0 ? ilvlRaw : (style?.ilvl ?? 0);

  let list: ParagraphMeta["list"] = null;
  if (numId && numId !== "0") {
    const level = numbering.getLevel(numId, ilvl);
    if (level) {
      const number = level.ordered ? listCounter.next(numId, ilvl, level.start) : 0;
      list = { numId, ordered: level.ordered, ilvl, number };
    }
  }

  const pRPr = pPr ? firstChild(pPr, "rPr") : null;
  const delBreak = pRPr ? firstChild(pRPr, "del") : null;
  const insBreak = pRPr ? firstChild(pRPr, "ins") : null;

  const rawStyleRun = style?.run ?? {};
  // Headings are already styled as headings in Markdown; don't wrap them in **...** from the Heading style.
  const styleRun: RunStyleProps =
    headingLevel !== null ? { ...rawStyleRun, bold: undefined } : rawStyleRun;

  return {
    meta: {
      headingLevel,
      isQuote,
      list,
      hasBottomBorder: hasBottomBorder(pPr),
    },
    styleRun,
    delBreak,
    insBreak,
  };
}

function resolveRunMarks(
  rPr: Element | null,
  paraStyleRun: RunStyleProps,
  styles: ReadonlyMap<string, ResolvedStyle>,
  href: string | null,
): { bold: boolean; italic: boolean; strike: boolean; code: boolean; href: string | null } {
  const rStyleEl = rPr ? firstChild(rPr, "rStyle") : null;
  const rStyleId = rStyleEl ? attr(rStyleEl, "val") : null;
  const charStyle = rStyleId ? styles.get(rStyleId) : undefined;
  const direct = extractRunProps(rPr);

  return {
    bold: direct.bold ?? charStyle?.run.bold ?? paraStyleRun.bold ?? false,
    italic: direct.italic ?? charStyle?.run.italic ?? paraStyleRun.italic ?? false,
    strike: direct.strike ?? charStyle?.run.strike ?? paraStyleRun.strike ?? false,
    code:
      direct.code ??
      charStyle?.run.code ??
      (charStyle?.isCode ? true : undefined) ??
      paraStyleRun.code ??
      false,
    href,
  };
}

function imageExtensionFromTarget(target: string): string {
  const filename = target.split("/").at(-1) ?? "";
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return "bin";
  const raw = filename
    .slice(dot + 1)
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
  if (!raw) return "bin";
  return NORMALIZED_EXT[raw] ?? raw;
}

function renderCommentBody(
  commentEl: Element,
  styles: ReadonlyMap<string, ResolvedStyle>,
  rels: ReadonlyMap<string, Relationship>,
): string {
  const paragraphs: string[] = [];

  const walkInline = (
    parent: Element,
    paraStyleRun: RunStyleProps,
    href: string | null,
    tokens: InlineToken[],
  ) => {
    for (const child of childElements(parent)) {
      const name = localNameOf(child);
      if (name === "hyperlink") {
        const rId = attr(child, "id");
        const rel = rId ? rels.get(rId) : undefined;
        const linkHref =
          rel &&
          (rel.targetMode?.toLowerCase() === "external" || /^[a-z][a-z\d+.-]*:/i.test(rel.target))
            ? rel.target
            : href;
        walkInline(child, paraStyleRun, linkHref, tokens);
      } else if (name === "r") {
        const rPr = firstChild(child, "rPr");
        const marks = resolveRunMarks(rPr, paraStyleRun, styles, href);
        for (const sub of childElements(child)) {
          const subName = localNameOf(sub);
          if (subName === "t") {
            const text = sub.textContent ?? "";
            if (text) tokens.push({ kind: "text", text, ...marks });
          } else if (subName === "br") {
            tokens.push({ kind: "break" });
          } else if (subName === "tab") {
            tokens.push({ kind: "text", text: " ", ...marks });
          }
        }
      } else if (name === "ins" || name === "smartTag" || name === "sdt") {
        const target = name === "sdt" ? (firstChild(child, "sdtContent") ?? child) : child;
        walkInline(target, paraStyleRun, href, tokens);
      }
    }
  };

  for (const child of childElements(commentEl)) {
    if (localNameOf(child) !== "p") continue;
    const pPr = firstChild(child, "pPr");
    const pStyleEl = pPr ? firstChild(pPr, "pStyle") : null;
    const styleId = pStyleEl ? attr(pStyleEl, "val") : null;
    const styleRun = (styleId ? styles.get(styleId)?.run : undefined) ?? {};
    const tokens: InlineToken[] = [];
    walkInline(child, styleRun, null, tokens);
    const rendered = formatInlineTokens(tokens, false);
    if (rendered.length > 0) paragraphs.push(rendered);
  }

  return paragraphs.join("\n\n");
}

const { docx: LIMITS } = CONVERSION_LIMITS;
const XML_PARTS = new Set([
  "word/document.xml",
  "word/_rels/document.xml.rels",
  "word/styles.xml",
  "word/numbering.xml",
  "word/comments.xml",
  "word/commentsExtended.xml",
  "docProps/core.xml",
]);

function unzipDocx(bytes: Uint8Array): Unzipped {
  let entries = 0;
  let total = 0;
  try {
    return unzipSync(bytes, {
      filter(file) {
        entries += 1;
        if (entries > LIMITS.entries)
          throw new ConversionRefused("hostile", "The .docx has too many entries.");
        if (!XML_PARTS.has(file.name) && !file.name.startsWith("word/media/")) return false;
        // fflate inflates into a buffer of the declared size, so a lying header cannot overrun it.
        if (file.originalSize > LIMITS.entryBytes)
          throw new ConversionRefused("hostile", "A part of the .docx is too large.");
        total += file.originalSize;
        if (total > LIMITS.totalBytes)
          throw new ConversionRefused("hostile", "The .docx inflates to too much data.");
        return true;
      },
    });
  } catch (cause) {
    if (cause instanceof ConversionRefused) throw cause;
    throw new Error(
      `Invalid .docx archive: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}

function zipText(files: Unzipped, path: string): string | null {
  const data = files[path];
  return data ? new TextDecoder("utf-8").decode(data) : null;
}

export async function convertDocx(
  bytes: Uint8Array,
  options: ConvertDocxOptions,
): Promise<ConvertedDocx> {
  const files = unzipDocx(bytes);
  const documentXml = zipText(files, "word/document.xml");
  if (!documentXml) {
    throw new Error("Invalid .docx archive: missing word/document.xml");
  }
  const relsXml = zipText(files, "word/_rels/document.xml.rels");
  const stylesXml = zipText(files, "word/styles.xml");
  const numberingXml = zipText(files, "word/numbering.xml");
  const commentsXml = zipText(files, "word/comments.xml");
  const commentsExtXml = zipText(files, "word/commentsExtended.xml");
  const coreXml = zipText(files, "docProps/core.xml");

  const doc = parseXml(documentXml, "word/document.xml");
  const body = firstChild(doc.documentElement, "body");
  if (!body) {
    throw new Error("Invalid .docx archive: missing w:body");
  }

  const rels = parseRelationships(relsXml);
  const styles = parseStyles(stylesXml);
  const numbering = parseNumbering(numberingXml);
  const rawComments = parseComments(commentsXml, commentsExtXml);
  const documentModifiedAt = parseCoreModifiedAt(coreXml);

  const images: ExtractedImage[] = [];
  const imageNameByHash = new Map<string, string>();
  const imagePrefix = options.imagePrefix ?? "";

  const registerImage = (rId: string): { src: string } | null => {
    const rel = rels.get(rId);
    if (!rel || rel.targetMode?.toLowerCase() === "external") return null;
    const resolved = resolveWordTarget(rel.target);
    if (!resolved) return null;
    const data = resolved.startsWith("word/media/") ? files[resolved] : undefined;
    if (!data) return null;
    const sha256 = createHash("sha256").update(data).digest("hex");
    let name = imageNameByHash.get(sha256);
    if (!name) {
      const ext = imageExtensionFromTarget(resolved);
      name = `${imagePrefix}image-${images.length + 1}.${ext}`;
      imageNameByHash.set(sha256, name);
      images.push({
        name,
        bytes: data,
        mimeType: IMAGE_MIME_BY_EXT[ext] ?? "application/octet-stream",
        sha256,
      });
    }
    return { src: encodeImagePath(options.imageFolder, name) };
  };

  const original = new ViewBuffer();
  const accepted = new ViewBuffer();
  const originalListCounter = new ListCounter();
  const acceptedListCounter = new ListCounter();
  const revisions: RevisionTracking = { insertions: 0, deletions: 0, authors: new Set() };
  const activeComments = new Set<string>();
  const commentExposure = new Map<string, CommentExposure>();

  const recordRevision = (kind: "ins" | "del", el: Element) => {
    if (kind === "ins") revisions.insertions += 1;
    else revisions.deletions += 1;
    const author = attr(el, "author")?.trim();
    if (author) revisions.authors.add(author);
  };

  const recordCommentExposure = (inOriginal: boolean, inAccepted: boolean) => {
    if (activeComments.size === 0) return;
    for (const id of activeComments) {
      let exp = commentExposure.get(id);
      if (!exp) {
        exp = { sawNormal: false, sawDeleted: false, sawInserted: false };
        commentExposure.set(id, exp);
      }
      if (inOriginal && inAccepted) exp.sawNormal = true;
      else if (inOriginal && !inAccepted) exp.sawDeleted = true;
      else if (!inOriginal && inAccepted) exp.sawInserted = true;
    }
  };

  const walkRunChildren = (
    runEl: Element,
    marks: { bold: boolean; italic: boolean; strike: boolean; code: boolean; href: string | null },
    inOriginal: boolean,
    inAccepted: boolean,
    origBuf: ViewBuffer,
    accBuf: ViewBuffer,
  ) => {
    for (const sub of childElements(runEl)) {
      const name = localNameOf(sub);
      if (name === "t" || name === "delText") {
        const text = sub.textContent ?? "";
        if (!text) continue;
        recordCommentExposure(inOriginal, inAccepted);
        if (inOriginal) origBuf.pushText(text, marks);
        if (inAccepted) accBuf.pushText(text, marks);
      } else if (name === "tab") {
        recordCommentExposure(inOriginal, inAccepted);
        if (inOriginal) origBuf.pushText(" ", marks);
        if (inAccepted) accBuf.pushText(" ", marks);
      } else if (name === "br") {
        const brType = attr(sub, "type")?.toLowerCase();
        if (brType === "page" || brType === "column") continue;
        if (inOriginal) origBuf.pushBreak();
        if (inAccepted) accBuf.pushBreak();
      } else if (name === "drawing") {
        const blip = findDescendant(sub, "blip");
        const rId = blip ? attr(blip, "embed") : null;
        if (!rId) continue;
        const img = registerImage(rId);
        if (!img) continue;
        const docPr = findDescendant(sub, "docPr");
        const alt = (docPr ? attr(docPr, "descr") : null)?.replace(/\s+/g, " ").trim() ?? "";
        if (inOriginal) origBuf.pushImage(alt, img.src);
        if (inAccepted) accBuf.pushImage(alt, img.src);
      } else if (name === "pict") {
        const imagedata = findDescendant(sub, "imagedata");
        if (!imagedata) continue;
        const rId = attr(imagedata, "id");
        if (!rId) continue;
        const img = registerImage(rId);
        if (!img) continue;
        const alt = attr(imagedata, "title")?.replace(/\s+/g, " ").trim() ?? "";
        if (inOriginal) origBuf.pushImage(alt, img.src);
        if (inAccepted) accBuf.pushImage(alt, img.src);
      }
    }
  };

  const walkParagraphChildren = (
    parent: Element,
    paraStyleRun: RunStyleProps,
    href: string | null,
    inOriginal: boolean,
    inAccepted: boolean,
    origBuf: ViewBuffer,
    accBuf: ViewBuffer,
  ) => {
    for (const child of childElements(parent)) {
      const name = localNameOf(child);
      if (name === "pPr") continue;
      if (name === "commentRangeStart") {
        const id = attr(child, "id");
        if (id !== null) {
          activeComments.add(id);
          origBuf.markCommentStart(id);
          accBuf.markCommentStart(id);
        }
      } else if (name === "commentRangeEnd") {
        const id = attr(child, "id");
        if (id !== null) {
          activeComments.delete(id);
          origBuf.markCommentEnd(id);
          accBuf.markCommentEnd(id);
        }
      } else if (name === "ins" || name === "moveTo") {
        recordRevision("ins", child);
        walkParagraphChildren(child, paraStyleRun, href, false, inAccepted, origBuf, accBuf);
      } else if (name === "del" || name === "moveFrom") {
        recordRevision("del", child);
        walkParagraphChildren(child, paraStyleRun, href, inOriginal, false, origBuf, accBuf);
      } else if (name === "hyperlink") {
        const rId = attr(child, "id");
        const rel = rId ? rels.get(rId) : undefined;
        const linkHref =
          rel &&
          (rel.targetMode?.toLowerCase() === "external" || /^[a-z][a-z\d+.-]*:/i.test(rel.target))
            ? rel.target
            : href;
        walkParagraphChildren(
          child,
          paraStyleRun,
          linkHref,
          inOriginal,
          inAccepted,
          origBuf,
          accBuf,
        );
      } else if (name === "r") {
        const rPr = firstChild(child, "rPr");
        const marks = resolveRunMarks(rPr, paraStyleRun, styles, href);
        walkRunChildren(child, marks, inOriginal, inAccepted, origBuf, accBuf);
      } else if (name === "sdt") {
        const content = firstChild(child, "sdtContent");
        if (content) {
          walkParagraphChildren(
            content,
            paraStyleRun,
            href,
            inOriginal,
            inAccepted,
            origBuf,
            accBuf,
          );
        }
      } else if (name === "smartTag" || name === "customXml" || name === "fldSimple") {
        walkParagraphChildren(child, paraStyleRun, href, inOriginal, inAccepted, origBuf, accBuf);
      }
    }
  };

  const renderTable = (tblEl: Element) => {
    const origRows: string[][] = [];
    const accRows: string[][] = [];
    const origCells: ViewBuffer[] = [];
    const accCells: ViewBuffer[] = [];

    for (const rowEl of childElements(tblEl)) {
      if (localNameOf(rowEl) !== "tr") continue;
      const origRow: string[] = [];
      const accRow: string[] = [];

      for (const cellEl of childElements(rowEl)) {
        if (localNameOf(cellEl) !== "tc") continue;
        const cellOrig = new ViewBuffer();
        const cellAcc = new ViewBuffer();
        const cellOrigList = new ListCounter();
        const cellAccList = new ListCounter();

        for (const sub of childElements(cellEl)) {
          if (localNameOf(sub) !== "p") continue;
          const pPr = firstChild(sub, "pPr");
          const origMeta = paragraphMetaOf(pPr, styles, numbering, cellOrigList);
          const accMeta = paragraphMetaOf(pPr, styles, numbering, cellAccList);
          if (origMeta.delBreak) recordRevision("del", origMeta.delBreak);
          if (origMeta.insBreak) recordRevision("ins", origMeta.insBreak);
          cellOrig.beginParagraph(origMeta.meta);
          cellAcc.beginParagraph(accMeta.meta);
          walkParagraphChildren(sub, origMeta.styleRun, null, true, true, cellOrig, cellAcc);
          cellOrig.endParagraph(origMeta.insBreak !== null);
          cellAcc.endParagraph(origMeta.delBreak !== null);
        }

        const formatCell = (buf: ViewBuffer, cells: ViewBuffer[]): string => {
          buf.flushParagraph();
          cells.push(buf);
          return buf.blocks
            .map((b) => b.markdown.replace(/\n/g, "<br>").replace(/\|/g, "\\|"))
            .join("<br>")
            .trim();
        };

        origRow.push(formatCell(cellOrig, origCells));
        accRow.push(formatCell(cellAcc, accCells));
      }

      if (origRow.length > 0) origRows.push(origRow);
      if (accRow.length > 0) accRows.push(accRow);
    }

    const toGfmTable = (rows: string[][]): string => {
      if (rows.length === 0) return "";
      const colCount = Math.max(...rows.map((r) => r.length));
      const padRow = (r: string[]) => {
        const cells = Array.from({ length: colCount }, (_, i) => r[i] ?? "");
        return `| ${cells.join(" | ")} |`;
      };
      const header = padRow(rows[0] ?? []);
      const sep = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
      const bodyRows = rows.slice(1).map(padRow);
      return [header, sep, ...bodyRows].join("\n");
    };

    original.pushTable(toGfmTable(origRows), origCells);
    accepted.pushTable(toGfmTable(accRows), accCells);
  };

  const walkContainer = (container: Element) => {
    for (const child of childElements(container)) {
      const name = localNameOf(child);
      if (name === "p") {
        const pPr = firstChild(child, "pPr");
        const origInfo = paragraphMetaOf(pPr, styles, numbering, originalListCounter);
        const accInfo = paragraphMetaOf(pPr, styles, numbering, acceptedListCounter);
        if (origInfo.delBreak) recordRevision("del", origInfo.delBreak);
        if (origInfo.insBreak) recordRevision("ins", origInfo.insBreak);

        original.beginParagraph(origInfo.meta);
        accepted.beginParagraph(accInfo.meta);
        walkParagraphChildren(child, origInfo.styleRun, null, true, true, original, accepted);
        original.endParagraph(origInfo.insBreak !== null);
        accepted.endParagraph(origInfo.delBreak !== null);
      } else if (name === "tbl") {
        renderTable(child);
      } else if (name === "sdt") {
        const content = firstChild(child, "sdtContent");
        if (content) walkContainer(content);
      } else if (name === "commentRangeStart") {
        const id = attr(child, "id");
        if (id !== null) {
          activeComments.add(id);
          original.markCommentStart(id);
          accepted.markCommentStart(id);
        }
      } else if (name === "commentRangeEnd") {
        const id = attr(child, "id");
        if (id !== null) {
          activeComments.delete(id);
          original.markCommentEnd(id);
          accepted.markCommentEnd(id);
        }
      }
    }
  };

  walkContainer(body);

  const markdownOriginal = original.toMarkdown();
  const markdownAccepted = accepted.toMarkdown();

  const comments: DocxComment[] = rawComments.map((raw) => {
    const originalAnchor = original.computeAnchor(raw.id);
    const acceptedAnchor = accepted.computeAnchor(raw.id);
    const exp = commentExposure.get(raw.id);
    const onDeletedText =
      originalAnchor !== undefined &&
      acceptedAnchor === undefined &&
      (exp ? exp.sawDeleted && !exp.sawNormal && !exp.sawInserted : true);
    const onInsertedText =
      originalAnchor === undefined &&
      acceptedAnchor !== undefined &&
      (exp ? exp.sawInserted && !exp.sawNormal && !exp.sawDeleted : true);

    return {
      id: raw.id,
      parentId: raw.parentId,
      author: raw.author,
      initials: raw.initials,
      date: raw.date,
      body: renderCommentBody(raw.element, styles, rels),
      resolved: raw.resolved,
      anchors: {
        ...(originalAnchor ? { original: originalAnchor } : {}),
        ...(acceptedAnchor ? { accepted: acceptedAnchor } : {}),
      },
      onDeletedText,
      onInsertedText,
    };
  });

  const hasTrackedChanges = revisions.insertions > 0 || revisions.deletions > 0;

  return {
    markdownOriginal,
    markdownAccepted,
    hasTrackedChanges,
    trackedChangeSummary: {
      insertions: revisions.insertions,
      deletions: revisions.deletions,
      authors: [...revisions.authors],
    },
    documentModifiedAt,
    comments,
    images,
  };
}
