import {
  assertSafeXml,
  attr,
  boolProp,
  childElements,
  firstChild,
  localNameOf,
  parseXml,
} from "./xml.js";

export interface Relationship {
  id: string;
  target: string;
  targetMode: string | null;
  type: string;
}

export interface RunStyleProps {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
}

export interface ResolvedStyle {
  id: string;
  name: string;
  headingLevel: number | null;
  isQuote: boolean;
  isCode: boolean;
  numId: string | null;
  ilvl: number | null;
  run: RunStyleProps;
}

export interface NumberingLevel {
  ordered: boolean;
  start: number;
}

export interface NumberingMap {
  getLevel(numId: string, ilvl: number): NumberingLevel | null;
}

export interface RawComment {
  id: string;
  parentId: string | null;
  author: string;
  initials: string | null;
  date: string | null;
  resolved: boolean;
  element: Element;
}

const MONOSPACE_FONTS = new Set([
  "consolas",
  "courier",
  "courier new",
  "dejavu sans mono",
  "fira code",
  "inconsolata",
  "jetbrains mono",
  "liberation mono",
  "lucida console",
  "menlo",
  "monaco",
  "monospace",
  "roboto mono",
  "sf mono",
  "source code pro",
]);

const QUOTE_STYLE_NAMES = new Set([
  "quote",
  "intense quote",
  "intensequote",
  "block text",
  "blocktext",
  "blockquote",
]);
const CODE_STYLE_NAMES = new Set([
  "code",
  "code char",
  "codechar",
  "inline code",
  "inlinecode",
  "verbatim char",
  "verbatimchar",
  "html code",
  "htmlcode",
  "macro text",
  "macrotext",
]);

export function isMonospaceFont(rPr: Element | null): boolean {
  if (!rPr) return false;
  const rFonts = firstChild(rPr, "rFonts");
  if (!rFonts) return false;
  for (const key of ["ascii", "hAnsi", "cs"]) {
    const val = attr(rFonts, key)?.trim().toLowerCase();
    if (val && MONOSPACE_FONTS.has(val)) return true;
  }
  return false;
}

export function extractRunProps(rPr: Element | null): RunStyleProps {
  if (!rPr) return {};
  const bold = boolProp(rPr, "b");
  const italic = boolProp(rPr, "i");
  const strike = boolProp(rPr, "strike") ?? boolProp(rPr, "dstrike");
  const code = isMonospaceFont(rPr) ? true : undefined;
  return {
    ...(bold !== undefined ? { bold } : {}),
    ...(italic !== undefined ? { italic } : {}),
    ...(strike !== undefined ? { strike } : {}),
    ...(code !== undefined ? { code } : {}),
  };
}

export function parseRelationships(xml: string | null): Map<string, Relationship> {
  const map = new Map<string, Relationship>();
  if (!xml) return map;
  const doc = parseXml(xml, "word/_rels/document.xml.rels");
  for (const child of childElements(doc.documentElement)) {
    if (localNameOf(child) !== "Relationship") continue;
    const id = attr(child, "Id");
    const target = attr(child, "Target");
    if (!id || !target) continue;
    map.set(id, {
      id,
      target,
      targetMode: attr(child, "TargetMode"),
      type: attr(child, "Type") ?? "",
    });
  }
  return map;
}

export function resolveWordTarget(target: string): string | null {
  const cleaned = target.replace(/\\/g, "/");
  const full = cleaned.startsWith("/") ? cleaned.slice(1) : `word/${cleaned}`;
  const segments: string[] = [];
  for (const part of full.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (segments.length === 0) return null;
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  return segments.join("/");
}

function headingLevelFromName(id: string, name: string): number | null {
  for (const candidate of [id, name]) {
    const lower = candidate.trim().toLowerCase();
    const match = /^heading\s*([1-6])$/.exec(lower);
    if (match) return Number(match[1]);
    if (lower === "title") return 1;
  }
  return null;
}

export function parseStyles(xml: string | null): Map<string, ResolvedStyle> {
  if (!xml) return new Map();
  assertSafeXml(xml, "word/styles.xml");
  // Drop latent and table styles (~90% of typical Word styles.xml) before DOM parsing.
  const trimmed = xml
    .replace(/<[\w:]*latentStyles\b[\s\S]*?<\/[\w:]*latentStyles>/g, "")
    .replace(/<[\w:]*style\b[^>]*type="table"[\s\S]*?<\/[\w:]*style>/g, "");
  const doc = parseXml(trimmed, "word/styles.xml");

  interface RawStyle {
    id: string;
    name: string;
    basedOn: string | null;
    outlineLvl: number | null;
    numId: string | null;
    ilvl: number | null;
    run: RunStyleProps;
  }

  const rawMap = new Map<string, RawStyle>();
  for (const child of childElements(doc.documentElement)) {
    if (localNameOf(child) !== "style") continue;
    const id = attr(child, "styleId");
    if (!id) continue;
    const nameEl = firstChild(child, "name");
    const basedOnEl = firstChild(child, "basedOn");
    const pPr = firstChild(child, "pPr");
    const rPr = firstChild(child, "rPr");
    const outlineEl = pPr ? firstChild(pPr, "outlineLvl") : null;
    const outlineVal = outlineEl ? Number(attr(outlineEl, "val")) : Number.NaN;
    const numPr = pPr ? firstChild(pPr, "numPr") : null;
    const numIdEl = numPr ? firstChild(numPr, "numId") : null;
    const ilvlEl = numPr ? firstChild(numPr, "ilvl") : null;
    const ilvlVal = ilvlEl ? Number(attr(ilvlEl, "val")) : Number.NaN;

    rawMap.set(id, {
      id,
      name: attr(nameEl ?? child, "val") ?? id,
      basedOn: basedOnEl ? attr(basedOnEl, "val") : null,
      outlineLvl:
        Number.isInteger(outlineVal) && outlineVal >= 0 && outlineVal <= 5 ? outlineVal : null,
      numId: numIdEl ? attr(numIdEl, "val") : null,
      ilvl: Number.isInteger(ilvlVal) && ilvlVal >= 0 ? ilvlVal : null,
      run: extractRunProps(rPr),
    });
  }

  const resolved = new Map<string, ResolvedStyle>();
  const resolve = (id: string, visiting: Set<string>): ResolvedStyle | null => {
    const cached = resolved.get(id);
    if (cached) return cached;
    const raw = rawMap.get(id);
    if (!raw || visiting.has(id)) return null;
    visiting.add(id);
    const parent = raw.basedOn ? resolve(raw.basedOn, visiting) : null;
    visiting.delete(id);

    const idLower = raw.id.trim().toLowerCase();
    const nameLower = raw.name.trim().toLowerCase();
    const ownHeading =
      headingLevelFromName(raw.id, raw.name) ??
      (raw.outlineLvl !== null ? raw.outlineLvl + 1 : null);
    const ownQuote = QUOTE_STYLE_NAMES.has(idLower) || QUOTE_STYLE_NAMES.has(nameLower);
    const ownCode =
      CODE_STYLE_NAMES.has(idLower) || CODE_STYLE_NAMES.has(nameLower) || raw.run.code === true;

    const result: ResolvedStyle = {
      id: raw.id,
      name: raw.name,
      headingLevel: ownHeading ?? parent?.headingLevel ?? null,
      isQuote: ownQuote || (parent?.isQuote ?? false),
      isCode: ownCode || (parent?.isCode ?? false),
      numId: raw.numId ?? parent?.numId ?? null,
      ilvl: raw.ilvl ?? parent?.ilvl ?? null,
      run: {
        ...(parent?.run ?? {}),
        ...raw.run,
        ...(ownCode ? { code: true } : {}),
      },
    };
    resolved.set(id, result);
    return result;
  };

  for (const id of rawMap.keys()) {
    resolve(id, new Set());
  }
  return resolved;
}

export function parseNumbering(xml: string | null): NumberingMap {
  const abstractLevels = new Map<string, Map<number, NumberingLevel>>();
  const numToAbstract = new Map<string, string>();

  if (xml) {
    const doc = parseXml(xml, "word/numbering.xml");
    for (const child of childElements(doc.documentElement)) {
      const name = localNameOf(child);
      if (name === "abstractNum") {
        const abstractId = attr(child, "abstractNumId");
        if (!abstractId) continue;
        const levels = new Map<number, NumberingLevel>();
        for (const sub of childElements(child)) {
          if (localNameOf(sub) !== "lvl") continue;
          const ilvl = Number(attr(sub, "ilvl"));
          if (!Number.isInteger(ilvl)) continue;
          const numFmtEl = firstChild(sub, "numFmt");
          const fmt = attr(numFmtEl ?? sub, "val")?.toLowerCase() ?? "bullet";
          if (fmt === "none") continue;
          const startEl = firstChild(sub, "start");
          const startVal = Number(attr(startEl ?? sub, "val"));
          levels.set(ilvl, {
            ordered: fmt !== "bullet",
            start: Number.isInteger(startVal) && startVal > 0 ? startVal : 1,
          });
        }
        abstractLevels.set(abstractId, levels);
      } else if (name === "num") {
        const numId = attr(child, "numId");
        const abstractEl = firstChild(child, "abstractNumId");
        const abstractId = abstractEl ? attr(abstractEl, "val") : null;
        if (numId && abstractId) numToAbstract.set(numId, abstractId);
      }
    }
  }

  return {
    getLevel(numId: string, ilvl: number): NumberingLevel | null {
      const abstractId = numToAbstract.get(numId);
      if (!abstractId) return null;
      return abstractLevels.get(abstractId)?.get(ilvl) ?? null;
    },
  };
}

export function parseCoreModifiedAt(xml: string | null): string | null {
  if (!xml) return null;
  const doc = parseXml(xml, "docProps/core.xml");
  for (const child of childElements(doc.documentElement)) {
    if (localNameOf(child) === "modified") {
      const text = child.textContent?.trim();
      return text || null;
    }
  }
  return null;
}

export function parseComments(
  commentsXml: string | null,
  commentsExtendedXml: string | null,
): RawComment[] {
  if (!commentsXml) return [];
  const doc = parseXml(commentsXml, "word/comments.xml");

  const paraIdToCommentId = new Map<string, string>();
  const commentLastParaId = new Map<string, string>();
  const rawComments: RawComment[] = [];

  for (const child of childElements(doc.documentElement)) {
    if (localNameOf(child) !== "comment") continue;
    const id = attr(child, "id");
    if (id === null) continue;

    let lastParaId: string | null = null;
    for (const p of childElements(child)) {
      if (localNameOf(p) !== "p") continue;
      const paraId = attr(p, "paraId");
      if (paraId) {
        paraIdToCommentId.set(paraId, id);
        lastParaId = paraId;
      }
    }
    if (lastParaId) commentLastParaId.set(id, lastParaId);

    const initials = attr(child, "initials");
    const date = attr(child, "date");
    rawComments.push({
      id,
      parentId: null,
      author: attr(child, "author") ?? "",
      initials: initials || null,
      date: date || null,
      resolved: false,
      element: child,
    });
  }

  if (commentsExtendedXml) {
    const extDoc = parseXml(commentsExtendedXml, "word/commentsExtended.xml");
    const extByParaId = new Map<string, { parentParaId: string | null; done: boolean }>();
    for (const child of childElements(extDoc.documentElement)) {
      if (localNameOf(child) !== "commentEx") continue;
      const paraId = attr(child, "paraId");
      if (!paraId) continue;
      const doneVal = attr(child, "done");
      extByParaId.set(paraId, {
        parentParaId: attr(child, "paraIdParent"),
        done: doneVal === "1" || doneVal?.toLowerCase() === "true",
      });
    }

    for (const comment of rawComments) {
      const lastParaId = commentLastParaId.get(comment.id);
      if (!lastParaId) continue;
      const ext = extByParaId.get(lastParaId);
      if (!ext) continue;
      if (ext.parentParaId) {
        const parentId = paraIdToCommentId.get(ext.parentParaId);
        if (parentId && parentId !== comment.id) {
          comment.parentId = parentId;
        }
      }
      comment.resolved = ext.done;
    }
  }

  return rawComments;
}
