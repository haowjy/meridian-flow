import { createHash } from "node:crypto";
import path from "node:path";
import { type Unzipped, unzipSync } from "fflate";
import { Parser } from "htmlparser2";
import rehypeParse from "rehype-parse";
import rehypeRemark from "rehype-remark";
import remarkGfm from "remark-gfm";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import type { ExtractedImage } from "../docx/types.ts";
import { CONVERSION_LIMITS, ConversionRefused, createTextBuilder } from "../text/limits.ts";
import type { ConvertEpubOptions, ConvertedEpub, EpubNode } from "./types.ts";

const { epub: LIMITS } = CONVERSION_LIMITS;
const ENTITY_DECLARATION = /<!ENTITY/i;
const CONTENT_TYPES = new Set(["application/xhtml+xml", "text/html"]);
const DROPPED_TAGS = new Set([
  "head",
  "script",
  "style",
  "audio",
  "video",
  "iframe",
  "noscript",
  "rp",
]);
const EXTERNAL_HREF = /^(?:https?:|mailto:)/i;
const SCHEME_PREFIX = /^[a-z][a-z\d+.-]*:/i;

const DRM_MARKER_PATHS = ["META-INF/rights.xml", "META-INF/sinf.xml", "META-INF/license.lcpl"];
const FONT_OBFUSCATION_ALGORITHMS = new Set([
  "http://www.idpf.org/2008/embedding",
  "http://ns.adobe.com/pdf/enc#RC",
]);

const XML_PI_PREFIX = /^\s*<\?xml[\s\S]*?\?>\s*/i;
// XHTML lets any element self-close; an HTML5 parser honours `/>` only on void elements, so a
// `<title/>` or `<script src="…"/>` would swallow the rest of the file as raw text.
const SELF_CLOSING_TAG = /<([a-z][\w:.-]*)((?:\s(?:[^>"']|"[^"]*"|'[^']*')*)?)\/>/gi;
const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const XML_ENCODING_RE = /<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i;
const META_CHARSET_RE = /<meta[^>]*charset\s*=\s*["']?([^"'\s;/>]+)/i;
const NOISE_NAV_TYPES = new Set(["page-list", "landmarks"]);
const NOISE_NAV_ROLES = new Set(["doc-pagelist", "doc-landmarks"]);

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/bmp": "bmp",
  "image/avif": "avif",
  "image/tiff": "tiff",
};

const EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  avif: "image/avif",
  tif: "image/tiff",
  tiff: "image/tiff",
};

type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

type ManifestItem = {
  id: string;
  href: string;
  entryPath: string | null;
  type: string;
  properties: Set<string>;
};

type SpineRef = {
  idref: string;
  linear: boolean;
};

type SpineEntry = {
  entryPath: string;
  linear: boolean;
  isNav: boolean;
  isCover: boolean;
};

type OpfPackage = {
  title: string | null;
  manifestById: Map<string, ManifestItem>;
  manifestByPath: Map<string, ManifestItem>;
  spineRefs: SpineRef[];
  spineTocId: string | null;
  guideTocPath: string | null;
};

type RawTocItem = {
  label: string;
  entryPath: string | null;
  fragment: string | null;
  children: RawTocItem[];
};

type SpanBoundary = {
  spinePos: number;
  anchorPos: number;
};

type FlatTocEntry = {
  item: RawTocItem;
  preOrder: number;
  spinePos: number;
  anchorPos: number;
  hasLinkedChildren: boolean;
  spanEnd: SpanBoundary | null;
  skippedDuplicate: boolean;
};

interface ZipIndex {
  readonly names: ReadonlySet<string>;
  resolve(candidate: string): string | null;
  findFallbackOpf(): string | null;
}

function localName(name: string): string {
  const idx = name.lastIndexOf(":");
  return (idx >= 0 ? name.slice(idx + 1) : name).toLowerCase();
}

function createZipIndex(bytes: Uint8Array): ZipIndex {
  const names = new Set<string>();
  const bySlash = new Map<string, string>();
  const byNfc = new Map<string, string>();
  const byLowerNfc = new Map<string, string>();
  let total = 0;

  try {
    unzipSync(bytes, {
      filter(file) {
        if (names.size >= LIMITS.entries)
          throw new ConversionRefused("hostile", "The EPUB has too many entries.");
        if (file.originalSize > LIMITS.entryBytes)
          throw new ConversionRefused("hostile", "An entry in the EPUB is too large.");
        total += file.originalSize;
        if (total > LIMITS.totalBytes)
          throw new ConversionRefused("hostile", "The EPUB inflates to too much data.");
        names.add(file.name);
        const slashed = file.name.replace(/\\/g, "/");
        if (!bySlash.has(slashed)) bySlash.set(slashed, file.name);
        const nfc = slashed.normalize("NFC");
        if (!byNfc.has(nfc)) byNfc.set(nfc, file.name);
        const lower = nfc.toLowerCase();
        if (!byLowerNfc.has(lower)) byLowerNfc.set(lower, file.name);
        return false;
      },
    });
  } catch (error) {
    if (error instanceof ConversionRefused) throw error;
    throw new ConversionRefused("unreadable", "The file is not a readable EPUB archive.");
  }

  return {
    names,
    resolve(candidate: string): string | null {
      if (names.has(candidate)) return candidate;
      const slashed = candidate.replace(/\\/g, "/");
      const slashHit = bySlash.get(slashed);
      if (slashHit !== undefined) return slashHit;
      const nfc = slashed.normalize("NFC");
      const nfcHit = byNfc.get(nfc);
      if (nfcHit !== undefined) return nfcHit;
      return byLowerNfc.get(nfc.toLowerCase()) ?? null;
    },
    findFallbackOpf(): string | null {
      for (const name of names) {
        const slashed = name.replace(/\\/g, "/");
        if (/^__MACOSX\//i.test(slashed)) continue;
        if (slashed.split("/").some((segment) => segment.startsWith("."))) continue;
        if (/\.opf$/i.test(slashed)) return name;
      }
      return null;
    },
  };
}

function inflateText(bytes: Uint8Array, wanted: ReadonlySet<string>): Unzipped {
  if (wanted.size === 0) return {};
  let total = 0;
  try {
    return unzipSync(bytes, {
      filter(file) {
        if (!wanted.has(file.name)) return false;
        if (file.originalSize > LIMITS.textEntryBytes)
          throw new ConversionRefused("hostile", "A chapter in the EPUB is too large.");
        total += file.originalSize;
        if (total > LIMITS.textTotalBytes)
          throw new ConversionRefused("hostile", "The EPUB's text is too large.");
        return true;
      },
    });
  } catch (error) {
    if (error instanceof ConversionRefused) throw error;
    throw new ConversionRefused("unreadable", "The file is not a readable EPUB archive.");
  }
}

function inflateBinary(bytes: Uint8Array, wanted: ReadonlySet<string>): Unzipped {
  if (wanted.size === 0) return {};
  let total = 0;
  try {
    return unzipSync(bytes, {
      filter(file) {
        if (!wanted.has(file.name)) return false;
        if (file.originalSize > LIMITS.entryBytes)
          throw new ConversionRefused("hostile", "An asset in the EPUB is too large.");
        total += file.originalSize;
        if (total > LIMITS.totalBytes)
          throw new ConversionRefused("hostile", "The EPUB's assets are too large.");
        return true;
      },
    });
  } catch (error) {
    if (error instanceof ConversionRefused) throw error;
    throw new ConversionRefused("unreadable", "The file is not a readable EPUB archive.");
  }
}

function decodeXmlBytes(data: Uint8Array): string {
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(data);
  }
  if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(data);
  }
  const withoutUtf8Bom =
    data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf
      ? data.subarray(3)
      : data;

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(withoutUtf8Bom);
  } catch {
    const head = new TextDecoder("latin1").decode(withoutUtf8Bom.subarray(0, 2048));
    const label = (
      head.match(XML_ENCODING_RE)?.[1] ??
      head.match(META_CHARSET_RE)?.[1] ??
      ""
    ).trim();
    if (label) {
      try {
        return new TextDecoder(label).decode(withoutUtf8Bom);
      } catch {
        // Unknown or unsupported label — fall back to non-fatal UTF-8 below.
      }
    }
    return new TextDecoder("utf-8").decode(withoutUtf8Bom);
  }
}

function xmlText(data: Uint8Array): string {
  const text = decodeXmlBytes(data);
  if (ENTITY_DECLARATION.test(text))
    throw new ConversionRefused("hostile", "The EPUB declares XML entities, which are refused.");
  return text;
}

function normalizeXhtmlForHtml5(xhtml: string): string {
  return xhtml
    .replace(XML_PI_PREFIX, "")
    .replace(SELF_CLOSING_TAG, (match, tag: string, attrs: string) =>
      VOID_ELEMENTS.has(tag.toLowerCase()) ? match : `<${tag}${attrs}></${tag}>`,
    );
}

function hasDrmEncryption(xml: string): boolean {
  let encrypted = false;
  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (encrypted) return;
        if (localName(name) === "encryptionmethod") {
          const algorithm = (attribs.Algorithm ?? attribs.algorithm ?? "").trim();
          if (!FONT_OBFUSCATION_ALGORITHMS.has(algorithm)) {
            encrypted = true;
          }
        }
      },
    },
    { xmlMode: true },
  );
  parser.write(xml);
  parser.end();
  return encrypted;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Resolves an href relative to an archive member path, preventing zip-slip / root escape.
 * Returns null for external schemes or paths escaping the archive root.
 */
function resolveEntry(from: string, rawHref: string): string | null {
  const normalizedFrom = from.replace(/\\/g, "/");
  const trimmed = rawHref.trim();
  const withoutHash = trimmed.split("#")[0] ?? "";
  const withoutQuery = withoutHash.split("?")[0] ?? "";
  if (SCHEME_PREFIX.test(withoutQuery)) return null;
  const decoded = safeDecode(withoutQuery).replace(/\\/g, "/");
  if (SCHEME_PREFIX.test(decoded)) return null;
  if (!decoded) {
    const normalizedSelf = path.posix.normalize(normalizedFrom);
    return normalizedSelf === ".." || normalizedSelf.startsWith("../") ? null : normalizedSelf;
  }
  const normalized = decoded.startsWith("/")
    ? path.posix.normalize(decoded.slice(1))
    : path.posix.normalize(
        path.posix.dirname(normalizedFrom) === "."
          ? decoded
          : path.posix.join(path.posix.dirname(normalizedFrom), decoded),
      );
  if (!normalized || normalized === "." || normalized === ".." || normalized.startsWith("../")) {
    return null;
  }
  return normalized;
}

function resolveTarget(
  from: string,
  rawHref: string,
  zipIndex: ZipIndex,
): { entryPath: string | null; fragment: string | null } {
  const trimmed = rawHref.trim();
  if (!trimmed) return { entryPath: null, fragment: null };
  const hashIndex = trimmed.indexOf("#");
  const rawFragment = hashIndex >= 0 ? safeDecode(trimmed.slice(hashIndex + 1)).trim() : "";
  const fragment = rawFragment.length > 0 ? rawFragment : null;
  const resolved = resolveEntry(from, trimmed);
  const canonical = resolved ? zipIndex.resolve(resolved) : null;
  if (!canonical) return { entryPath: null, fragment: null };
  return { entryPath: canonical, fragment };
}

function parseContainer(xml: string): string | null {
  let preferredRootfile: string | null = null;
  let firstRootfile: string | null = null;
  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (localName(name) === "rootfile" && attribs["full-path"]) {
          const fullPath = attribs["full-path"].trim();
          if (!fullPath) return;
          if (firstRootfile === null) firstRootfile = fullPath;
          const mediaType = (attribs["media-type"] ?? "").split(";")[0]?.trim().toLowerCase();
          if (mediaType === "application/oebps-package+xml" && preferredRootfile === null) {
            preferredRootfile = fullPath;
          }
        }
      },
    },
    { xmlMode: true },
  );
  parser.write(xml);
  parser.end();
  return preferredRootfile ?? firstRootfile;
}

function parseOpf(xml: string, packagePath: string, zipIndex: ZipIndex): OpfPackage {
  const manifestById = new Map<string, ManifestItem>();
  const manifestByPath = new Map<string, ManifestItem>();
  const spineRefs: SpineRef[] = [];
  let spineTocId: string | null = null;
  let guideTocPath: string | null = null;

  const titles: { id: string | null; text: string }[] = [];
  const titleTypes = new Map<string, string>();
  let titleDepth = 0;
  let currentTitleId: string | null = null;
  let currentTitleText = "";
  let metaTitleTypeTarget: string | null = null;
  let metaTitleTypeText = "";

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        const tag = localName(name);
        if (titleDepth > 0) {
          titleDepth++;
        } else if (tag === "title") {
          titleDepth = 1;
          currentTitleId = attribs.id?.trim() || null;
          currentTitleText = "";
        } else if (
          tag === "meta" &&
          attribs.property?.trim().toLowerCase() === "title-type" &&
          attribs.refines
        ) {
          metaTitleTypeTarget = attribs.refines.trim().replace(/^#/, "");
          metaTitleTypeText = "";
        } else if (tag === "item") {
          const id = attribs.id ?? "";
          const href = attribs.href ?? "";
          const type = (attribs["media-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
          const properties = new Set(
            (attribs.properties ?? "")
              .split(/\s+/)
              .map((token) => token.trim().toLowerCase())
              .filter(Boolean),
          );
          const resolved = href ? resolveEntry(packagePath, href) : null;
          const entryPath = resolved ? zipIndex.resolve(resolved) : null;
          const item: ManifestItem = { id, href, entryPath, type, properties };
          if (id) manifestById.set(id, item);
          if (entryPath && !manifestByPath.has(entryPath)) manifestByPath.set(entryPath, item);
        } else if (tag === "spine") {
          if (attribs.toc) spineTocId = attribs.toc;
        } else if (tag === "itemref") {
          if (attribs.idref) {
            spineRefs.push({
              idref: attribs.idref,
              linear: attribs.linear?.toLowerCase() !== "no",
            });
          }
        } else if (
          tag === "reference" &&
          guideTocPath === null &&
          attribs.type?.trim().toLowerCase() === "toc" &&
          attribs.href
        ) {
          const resolved = resolveEntry(packagePath, attribs.href);
          if (resolved) guideTocPath = zipIndex.resolve(resolved);
        }
      },
      ontext(data) {
        if (titleDepth > 0) currentTitleText += data;
        if (metaTitleTypeTarget !== null) metaTitleTypeText += data;
      },
      onclosetag(name) {
        const tag = localName(name);
        if (titleDepth > 0 && --titleDepth === 0) {
          const cleaned = currentTitleText.trim().replace(/\s+/g, " ");
          if (cleaned) titles.push({ id: currentTitleId, text: cleaned });
          currentTitleId = null;
          currentTitleText = "";
        } else if (tag === "meta" && metaTitleTypeTarget !== null) {
          const value = metaTitleTypeText.trim().toLowerCase();
          if (value) titleTypes.set(metaTitleTypeTarget, value);
          metaTitleTypeTarget = null;
          metaTitleTypeText = "";
        }
      },
    },
    { xmlMode: true },
  );
  parser.write(xml);
  parser.end();

  const mainTitle =
    titles.find((entry) => entry.id !== null && titleTypes.get(entry.id) === "main")?.text ??
    titles[0]?.text ??
    null;

  return { title: mainTitle, manifestById, manifestByPath, spineRefs, spineTocId, guideTocPath };
}

function parseEpub3Nav(xhtml: string, navPath: string, zipIndex: ZipIndex): RawTocItem[] {
  const parseNavMatching = (matchTocOnly: boolean): RawTocItem[] => {
    const roots: RawTocItem[] = [];
    let navDepth = 0;
    let foundNav = false;
    const liStack: { item: RawTocItem; olDepth: number; inLabel: boolean }[] = [];
    let currentOlDepth = 0;

    const parser = new Parser(
      {
        onopentag(name, attribs) {
          const tag = localName(name);
          if (navDepth > 0) {
            navDepth++;
            if (tag === "ol") {
              currentOlDepth++;
            } else if (tag === "li") {
              const parent = liStack.at(-1);
              const item: RawTocItem = {
                label: "",
                entryPath: null,
                fragment: null,
                children: [],
              };
              if (parent) parent.item.children.push(item);
              else roots.push(item);
              liStack.push({ item, olDepth: currentOlDepth, inLabel: false });
            } else if (tag === "a" || tag === "span") {
              const current = liStack.at(-1);
              if (current && current.olDepth === currentOlDepth && !current.item.label.trim()) {
                current.inLabel = true;
                if (tag === "a" && attribs.href && !current.item.entryPath) {
                  const target = resolveTarget(navPath, attribs.href, zipIndex);
                  current.item.entryPath = target.entryPath;
                  current.item.fragment = target.fragment;
                }
              }
            }
          } else if (!foundNav && tag === "nav") {
            const epubType = (attribs["epub:type"] ?? attribs.type ?? "").split(/\s+/);
            const isToc = epubType.includes("toc") || attribs.role === "doc-toc";
            if (!matchTocOnly || isToc) {
              navDepth = 1;
              foundNav = true;
            }
          }
        },
        ontext(data) {
          if (navDepth <= 0) return;
          const current = liStack.at(-1);
          if (!current || current.olDepth !== currentOlDepth) return;
          if (current.inLabel || !current.item.entryPath) {
            current.item.label += data;
          }
        },
        onclosetag(name) {
          if (navDepth <= 0) return;
          const tag = localName(name);
          if (tag === "a" || tag === "span") {
            const current = liStack.at(-1);
            if (current && current.olDepth === currentOlDepth) current.inLabel = false;
          } else if (tag === "li") {
            const popped = liStack.pop();
            if (popped) popped.item.label = popped.item.label.trim().replace(/\s+/g, " ");
          } else if (tag === "ol") {
            currentOlDepth = Math.max(0, currentOlDepth - 1);
          }
          navDepth--;
        },
      },
      { xmlMode: true },
    );
    parser.write(xhtml);
    parser.end();
    return roots;
  };

  const tocNav = parseNavMatching(true);
  return tocNav.length > 0 ? tocNav : parseNavMatching(false);
}

function parseNcx(xml: string, ncxPath: string, zipIndex: ZipIndex): RawTocItem[] {
  const roots: RawTocItem[] = [];
  let inNavMap = false;
  let inNavLabel = false;
  let inText = false;
  const stack: RawTocItem[] = [];

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        const tag = localName(name);
        if (tag === "navmap") {
          inNavMap = true;
        } else if (inNavMap && tag === "navpoint") {
          const item: RawTocItem = { label: "", entryPath: null, fragment: null, children: [] };
          const parent = stack.at(-1);
          if (parent) parent.children.push(item);
          else roots.push(item);
          stack.push(item);
        } else if (inNavMap && tag === "navlabel") {
          inNavLabel = true;
        } else if (inNavLabel && tag === "text") {
          inText = true;
        } else if (inNavMap && tag === "content" && attribs.src) {
          const current = stack.at(-1);
          if (current && !current.entryPath) {
            const target = resolveTarget(ncxPath, attribs.src, zipIndex);
            current.entryPath = target.entryPath;
            current.fragment = target.fragment;
          }
        }
      },
      ontext(data) {
        if (inText) {
          const current = stack.at(-1);
          if (current) current.label += data;
        }
      },
      onclosetag(name) {
        const tag = localName(name);
        if (tag === "text") {
          inText = false;
        } else if (tag === "navlabel") {
          inNavLabel = false;
        } else if (tag === "navpoint") {
          const popped = stack.pop();
          if (popped) popped.label = popped.label.trim().replace(/\s+/g, " ");
        } else if (tag === "navmap") {
          inNavMap = false;
        }
      },
    },
    { xmlMode: true },
  );
  parser.write(xml);
  parser.end();
  return roots;
}

function parseHtmlToc(xhtml: string, tocPath: string, zipIndex: ZipIndex): RawTocItem[] {
  const items: RawTocItem[] = [];
  let current: RawTocItem | null = null;

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (localName(name) === "a" && attribs.href) {
          const target = resolveTarget(tocPath, attribs.href, zipIndex);
          if (!target.entryPath) return;
          if (target.entryPath === tocPath && !target.fragment) return;
          current = {
            label: "",
            entryPath: target.entryPath,
            fragment: target.fragment,
            children: [],
          };
        }
      },
      ontext(data) {
        if (current) current.label += data;
      },
      onclosetag(name) {
        if (localName(name) === "a" && current) {
          current.label = current.label.trim().replace(/\s+/g, " ");
          if (current.label) items.push(current);
          current = null;
        }
      },
    },
    { xmlMode: true },
  );
  parser.write(xhtml);
  parser.end();
  return items;
}

function normalizeTocTree(items: readonly RawTocItem[]): RawTocItem[] {
  const out: RawTocItem[] = [];
  for (const item of items) {
    const children = normalizeTocTree(item.children);
    if (!item.label.trim() && !item.entryPath && children.length > 0) {
      out.push(...children);
      continue;
    }
    out.push({ ...item, children });
  }
  return out;
}

function sanitizeTitle(raw: string | null | undefined, fallback: string): string {
  const withoutControls = [...(raw ?? "")]
    .map((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code <= 0x1f || code === 0x7f ? " " : char;
    })
    .join("");
  const cleaned = withoutControls.replace(/[/\\]/g, "-").replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return fallback;
  return cleaned.length > 180 ? cleaned.slice(0, 180).trimEnd() : cleaned;
}

function findBody(root: HastNode): HastNode {
  const stack: HastNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (node.type === "element" && node.tagName === "body") return node;
    if (node.children) {
      for (let index = node.children.length - 1; index >= 0; index--) {
        const child = node.children[index];
        if (child) stack.push(child);
      }
    }
  }
  return root;
}

function extractHeadTitle(root: HastNode): string | null {
  let found: string | null = null;
  const walk = (node: HastNode): void => {
    if (found !== null) return;
    if (node.type === "element" && node.tagName === "title") {
      const text = collectText(node).trim().replace(/\s+/g, " ");
      if (text) found = text;
      return;
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  return found;
}

function collectText(node: HastNode): string {
  if (node.type === "text" && typeof node.value === "string") return node.value;
  return (node.children ?? []).map(collectText).join("");
}

function getElementId(node: HastNode): string | null {
  if (node.type !== "element" || !node.properties) return null;
  const id = node.properties.id;
  if (typeof id === "string" && id.trim()) return id.trim();
  if (node.tagName === "a") {
    const name = node.properties.name;
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  return null;
}

function collectAnchorOrder(body: HastNode): Map<string, number> {
  const order = new Map<string, number>();
  let position = 0;
  const walk = (node: HastNode): void => {
    const id = getElementId(node);
    if (id !== null && !order.has(id)) {
      order.set(id, ++position);
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(body);
  return order;
}

/**
 * Splits a body at its TOC anchors in one walk: each piece is keyed by the last boundary before
 * it (0 before the first), and a wrapper that straddles a boundary is cloned onto both sides.
 */
function partitionBody(
  body: HastNode,
  anchorOrder: ReadonlyMap<string, number>,
  boundaries: ReadonlySet<number>,
): Map<number, HastNode[]> {
  const positionOf = (node: HastNode): number => {
    const id = getElementId(node);
    return id !== null ? (anchorOrder.get(id) ?? 0) : 0;
  };
  const isBoundary = (position: number) => position > 0 && boundaries.has(position);
  const straddles = new WeakSet<HastNode>();
  const maxAnchor = new WeakMap<HastNode, number>();
  const annotate = (node: HastNode): number => {
    let max = positionOf(node);
    for (const child of node.children ?? []) {
      const childMax = annotate(child);
      if (childMax > max) max = childMax;
      if (straddles.has(child) || isBoundary(positionOf(child))) straddles.add(node);
    }
    maxAnchor.set(node, max);
    return max;
  };
  annotate(body);

  const sorted = [...boundaries].filter((position) => position > 0).sort((a, b) => a - b);
  let currentPos = 0;
  let segment = -1;
  const segmentKey = (): number => {
    while (segment + 1 < sorted.length && (sorted[segment + 1] ?? 0) <= currentPos) segment++;
    return segment >= 0 ? (sorted[segment] ?? 0) : 0;
  };
  const visit = (node: HastNode): { key: number; node: HastNode }[] => {
    currentPos = Math.max(currentPos, positionOf(node));
    if (!straddles.has(node)) {
      currentPos = Math.max(currentPos, maxAnchor.get(node) ?? 0);
      return [{ key: segmentKey(), node }];
    }
    const groups: { key: number; children: HastNode[] }[] = [];
    for (const child of node.children ?? []) {
      for (const piece of visit(child)) {
        const last = groups.at(-1);
        if (last?.key === piece.key) last.children.push(piece.node);
        else groups.push({ key: piece.key, children: [piece.node] });
      }
    }
    return groups.map(({ key, children }) => ({ key, node: { ...node, children } }));
  };

  const segments = new Map<number, HastNode[]>();
  for (const child of body.children ?? []) {
    for (const { key, node } of visit(child)) {
      const nodes = segments.get(key);
      if (nodes) nodes.push(node);
      else segments.set(key, [node]);
    }
  }
  return segments;
}

function findSvgImageHref(node: HastNode): string | null {
  if (node.type === "element" && node.tagName === "image" && node.properties) {
    for (const [key, value] of Object.entries(node.properties)) {
      if (/^(?:xlink:?)?href$/i.test(key) && typeof value === "string" && value.trim()) {
        return value.trim();
      }
    }
  }
  for (const child of node.children ?? []) {
    const found = findSvgImageHref(child);
    if (found) return found;
  }
  return null;
}

function findDescendantTag(node: HastNode, tagName: string): HastNode | null {
  for (const child of node.children ?? []) {
    if (child.type === "element" && child.tagName === tagName) return child;
    const nested = findDescendantTag(child, tagName);
    if (nested) return nested;
  }
  return null;
}

function isNoiseNav(node: HastNode): boolean {
  const props = node.properties;
  if (!props) return false;
  const role = typeof props.role === "string" ? props.role.trim().toLowerCase() : "";
  if (NOISE_NAV_ROLES.has(role)) return true;

  for (const [key, value] of Object.entries(props)) {
    if (!/^epub:?type$/i.test(key)) continue;
    const tokens = Array.isArray(value)
      ? value.flatMap((v) => String(v).split(/\s+/))
      : typeof value === "string"
        ? value.split(/\s+/)
        : [];
    if (tokens.some((token) => NOISE_NAV_TYPES.has(token.trim().toLowerCase()))) {
      return true;
    }
  }
  return false;
}

interface ImageRegistry {
  register(chapterPath: string, rawSrc: string): string | null;
  entries(): readonly { archivePath: string; name: string; mimeType: string }[];
}

function createImageRegistry(
  zipIndex: ZipIndex,
  manifestByPath: ReadonlyMap<string, ManifestItem>,
  imageFolder: string,
  imagePrefix: string,
): ImageRegistry {
  const byArchivePath = new Map<string, { archivePath: string; name: string; mimeType: string }>();
  const ordered: { archivePath: string; name: string; mimeType: string }[] = [];
  const folder = imageFolder.replace(/\/+$/, "");

  return {
    register(chapterPath, rawSrc) {
      const resolved = resolveEntry(chapterPath, rawSrc);
      const canonical = resolved ? zipIndex.resolve(resolved) : null;
      if (!canonical) return null;
      const existing = byArchivePath.get(canonical);
      if (existing) return folder ? `${folder}/${existing.name}` : existing.name;

      const manifestMime = manifestByPath.get(canonical)?.type ?? "";
      const rawExt = path.posix
        .extname(canonical.replace(/\\/g, "/"))
        .replace(/^\./, "")
        .toLowerCase();
      const ext = MIME_TO_EXT[manifestMime] ?? (rawExt === "jpeg" ? "jpg" : rawExt || "png");
      const mimeType = manifestMime.startsWith("image/")
        ? manifestMime
        : (EXT_TO_MIME[ext] ?? "application/octet-stream");
      const name = `${imagePrefix}image-${ordered.length + 1}.${ext}`;
      const record = { archivePath: canonical, name, mimeType };
      byArchivePath.set(canonical, record);
      ordered.push(record);
      return folder ? `${folder}/${name}` : name;
    },
    entries: () => ordered,
  };
}

function transformRubyChildren(
  children: readonly HastNode[],
  chapterPath: string,
  images: ImageRegistry,
): HastNode[] {
  const out: HastNode[] = [];
  for (const child of children) {
    if (child.type === "element") {
      const tag = child.tagName ?? "";
      if (tag === "rp") continue;
      if (tag === "rt") {
        const text = collectText(child).trim().replace(/\s+/g, " ");
        if (text) out.push({ type: "text", value: `（${text}）` });
        continue;
      }
      if (tag === "rb" || tag === "rbc" || tag === "rtc") {
        out.push(...transformRubyChildren(child.children ?? [], chapterPath, images));
        continue;
      }
    }
    out.push(...transformEpubHast(child, chapterPath, images));
  }
  return out;
}

function transformEpubHast(node: HastNode, chapterPath: string, images: ImageRegistry): HastNode[] {
  if (node.type === "comment" || node.type === "doctype") return [];
  if (node.type === "element") {
    const tag = node.tagName ?? "";
    if (DROPPED_TAGS.has(tag)) return [];
    if (tag === "nav" && isNoiseNav(node)) return [];
    if (tag === "ruby") {
      return transformRubyChildren(node.children ?? [], chapterPath, images);
    }
    if (tag === "picture") {
      const img = findDescendantTag(node, "img");
      return img ? transformEpubHast(img, chapterPath, images) : [];
    }
    if (tag === "svg") {
      const href = findSvgImageHref(node);
      if (!href) return [];
      const rewritten = images.register(chapterPath, href);
      if (!rewritten) return [];
      return [
        {
          type: "element",
          tagName: "img",
          properties: { src: rewritten, alt: "" },
          children: [],
        },
      ];
    }
    if (tag === "img") {
      const src = typeof node.properties?.src === "string" ? node.properties.src : "";
      const rewritten = src ? images.register(chapterPath, src) : null;
      if (!rewritten) return [];
      const alt = typeof node.properties?.alt === "string" ? node.properties.alt : "";
      return [
        {
          type: "element",
          tagName: "img",
          properties: { src: rewritten, alt },
          children: [],
        },
      ];
    }
    const children = (node.children ?? []).flatMap((child) =>
      transformEpubHast(child, chapterPath, images),
    );
    if (tag === "a") {
      const href = typeof node.properties?.href === "string" ? node.properties.href.trim() : "";
      if (EXTERNAL_HREF.test(href)) {
        return [{ ...node, properties: { href }, children }];
      }
      return children;
    }
    return [{ ...node, children }];
  }
  if (node.children) {
    return [
      {
        ...node,
        children: node.children.flatMap((child) => transformEpubHast(child, chapterPath, images)),
      },
    ];
  }
  return [node];
}

const htmlParser = unified().use(rehypeParse, { fragment: false });
const hastToMarkdown = unified()
  .use(rehypeRemark)
  .use(remarkGfm)
  .use(remarkStringify, { bullet: "-", fences: true, emphasis: "_", rule: "-" });

async function renderHastToMarkdown(
  nodes: HastNode[],
  chapterPath: string,
  images: ImageRegistry,
): Promise<string> {
  const transformed = nodes.flatMap((node) => transformEpubHast(node, chapterPath, images));
  if (transformed.length === 0) return "";
  const root: HastNode = { type: "root", children: transformed };
  const mdast = await hastToMarkdown.run(root as never);
  return String(hastToMarkdown.stringify(mdast as never)).trim();
}

function collectTocPaths(items: readonly RawTocItem[], allPaths: Set<string>): void {
  for (const item of items) {
    if (item.entryPath) allPaths.add(item.entryPath);
    collectTocPaths(item.children, allPaths);
  }
}

function firstHeadingOf(markdown: string): string | null {
  const match = markdown.match(/^#{1,6}\s+(.+)$/m);
  return match?.[1]?.trim() || null;
}

function hasReadableContent(markdown: string): boolean {
  return /\S/.test(markdown);
}

function isImageOnlyMarkdown(markdown: string): boolean {
  return /^!\[[^\]]*\]\([^)]+\)$/.test(markdown.trim());
}

function buildCombinedMarkdown(title: string | null, nodes: readonly EpubNode[]): string {
  const out = createTextBuilder();
  if (title) out.add(`# ${title}`);

  const append = (items: readonly EpubNode[], depth: number): boolean => {
    const hashes = "#".repeat(Math.min(depth, 6));
    for (const node of items) {
      if (node.kind === "folder") {
        if (!out.add(`${hashes} ${node.title}`) || !append(node.children, depth + 1)) return false;
      } else {
        const startsWithHeading = /^#{1,6}\s/.test(node.markdown);
        const piece = startsWithHeading
          ? node.markdown
          : `${hashes} ${node.title}\n\n${node.markdown}`;
        if (!out.add(piece)) return false;
      }
    }
    return true;
  };

  append(nodes, 2);
  return out.text();
}

export async function convertEpub(
  bytes: Uint8Array,
  options: ConvertEpubOptions,
): Promise<ConvertedEpub> {
  const zipIndex = createZipIndex(bytes);

  for (const marker of DRM_MARKER_PATHS) {
    if (zipIndex.resolve(marker) !== null) {
      throw new ConversionRefused("unreadable", "The EPUB is DRM-protected.");
    }
  }

  const encryptionPath = zipIndex.resolve("META-INF/encryption.xml");
  const containerPath = zipIndex.resolve("META-INF/container.xml");
  const metaWanted = new Set<string>();
  if (encryptionPath) metaWanted.add(encryptionPath);
  if (containerPath) metaWanted.add(containerPath);
  const metaFiles = inflateText(bytes, metaWanted);

  if (encryptionPath) {
    const encData = metaFiles[encryptionPath];
    if (encData && hasDrmEncryption(xmlText(encData))) {
      throw new ConversionRefused("unreadable", "The EPUB is DRM-protected.");
    }
  }

  let packagePath: string | null = null;
  const containerData = containerPath ? metaFiles[containerPath] : undefined;
  if (containerData) {
    const rawPackagePath = parseContainer(xmlText(containerData));
    const resolved = rawPackagePath ? resolveEntry("", rawPackagePath) : null;
    if (resolved) packagePath = zipIndex.resolve(resolved);
  }
  if (!packagePath) {
    packagePath = zipIndex.findFallbackOpf();
  }
  if (!packagePath) {
    throw new ConversionRefused("unreadable", "The EPUB names no package file.");
  }

  const packageData = inflateText(bytes, new Set([packagePath]))[packagePath];
  if (!packageData) throw new ConversionRefused("unreadable", "The EPUB package file is missing.");
  const opf = parseOpf(xmlText(packageData), packagePath, zipIndex);

  const effectiveSpine: SpineEntry[] = [];
  const spineIndexByPath = new Map<string, number>();
  for (const ref of opf.spineRefs) {
    const item = opf.manifestById.get(ref.idref);
    if (!item || !CONTENT_TYPES.has(item.type) || !item.entryPath) continue;
    if (spineIndexByPath.has(item.entryPath)) continue;
    const isCover =
      item.properties.has("cover-image") ||
      /cover/i.test(item.id) ||
      /cover/i.test(path.posix.basename(item.entryPath.replace(/\\/g, "/")));
    spineIndexByPath.set(item.entryPath, effectiveSpine.length);
    effectiveSpine.push({
      entryPath: item.entryPath,
      linear: ref.linear,
      isNav: item.properties.has("nav"),
      isCover,
    });
  }

  // Locate EPUB 3 nav, EPUB 2 NCX, and optional guide TOC.
  const navItem = [...opf.manifestById.values()].find(
    (item) => item.properties.has("nav") && item.entryPath !== null,
  );
  const ncxItem =
    (opf.spineTocId ? opf.manifestById.get(opf.spineTocId) : undefined) ??
    [...opf.manifestById.values()].find(
      (item) => item.type === "application/x-dtbncx+xml" && item.entryPath !== null,
    );

  const tocFilePaths = new Set<string>();
  if (navItem?.entryPath) tocFilePaths.add(navItem.entryPath);
  if (ncxItem?.entryPath) tocFilePaths.add(ncxItem.entryPath);
  if (opf.guideTocPath) tocFilePaths.add(opf.guideTocPath);
  const tocFiles = inflateText(bytes, tocFilePaths);

  let rawToc: RawTocItem[] = [];
  const navData = navItem?.entryPath ? tocFiles[navItem.entryPath] : undefined;
  if (navItem?.entryPath && navData) {
    rawToc = parseEpub3Nav(xmlText(navData), navItem.entryPath, zipIndex);
  }
  const ncxData = ncxItem?.entryPath ? tocFiles[ncxItem.entryPath] : undefined;
  if (rawToc.length === 0 && ncxItem?.entryPath && ncxData) {
    rawToc = parseNcx(xmlText(ncxData), ncxItem.entryPath, zipIndex);
  }
  const guideTocData = opf.guideTocPath ? tocFiles[opf.guideTocPath] : undefined;
  if (rawToc.length === 0 && opf.guideTocPath && guideTocData) {
    rawToc = parseHtmlToc(xmlText(guideTocData), opf.guideTocPath, zipIndex);
  }
  rawToc = normalizeTocTree(rawToc);

  const tocPaths = new Set<string>();
  collectTocPaths(rawToc, tocPaths);

  // Append valid content files referenced by TOC but omitted from <spine>.
  for (const tocPath of tocPaths) {
    if (spineIndexByPath.has(tocPath)) continue;
    const manifestItem = opf.manifestByPath.get(tocPath);
    if (manifestItem?.type && !CONTENT_TYPES.has(manifestItem.type)) continue;
    spineIndexByPath.set(tocPath, effectiveSpine.length);
    effectiveSpine.push({
      entryPath: tocPath,
      linear: false,
      isNav: manifestItem?.properties.has("nav") ?? false,
      isCover: false,
    });
  }

  const neededContentPaths = new Set<string>(effectiveSpine.map((entry) => entry.entryPath));
  if (neededContentPaths.size === 0) {
    throw new ConversionRefused("no_text", "The EPUB has no text.");
  }

  const contentFiles = inflateText(bytes, neededContentPaths);
  const images: ImageRegistry = options.textOnly
    ? { register: () => null, entries: () => [] }
    : createImageRegistry(
        zipIndex,
        opf.manifestByPath,
        options.imageFolder,
        options.imagePrefix ?? "",
      );

  type ParsedChapterFile = {
    body: HastNode;
    headTitle: string | null;
    anchorOrder: Map<string, number>;
  };
  const parsedFiles = new Map<string, ParsedChapterFile>();
  const getParsed = (entryPath: string): ParsedChapterFile | null => {
    const existing = parsedFiles.get(entryPath);
    if (existing) return existing;
    const data = contentFiles[entryPath];
    if (!data) return null;
    const normalized = normalizeXhtmlForHtml5(xmlText(data));
    const root = htmlParser.parse(normalized) as unknown as HastNode;
    const body = findBody(root);
    const headTitle = extractHeadTitle(root);
    const anchorOrder = collectAnchorOrder(body);
    const parsed: ParsedChapterFile = { body, headTitle, anchorOrder };
    parsedFiles.set(entryPath, parsed);
    return parsed;
  };

  // Flatten all linked TOC entries in pre-order to compute Calibre-style spans.
  const flatEntries: FlatTocEntry[] = [];
  const flatByItem = new Map<RawTocItem, FlatTocEntry>();
  let preOrderCounter = 0;

  const flattenToc = (items: readonly RawTocItem[]): boolean => {
    let anyLinked = false;
    for (const item of items) {
      const spinePos = item.entryPath ? spineIndexByPath.get(item.entryPath) : undefined;
      let entry: FlatTocEntry | null = null;
      if (item.entryPath && spinePos !== undefined) {
        const parsed = getParsed(item.entryPath);
        const anchorPos = item.fragment ? (parsed?.anchorOrder.get(item.fragment) ?? 0) : 0;
        entry = {
          item,
          preOrder: preOrderCounter++,
          spinePos,
          anchorPos,
          hasLinkedChildren: false,
          spanEnd: null,
          skippedDuplicate: false,
        };
        flatEntries.push(entry);
        flatByItem.set(item, entry);
        anyLinked = true;
      }
      const childHasLinked = flattenToc(item.children);
      if (entry) entry.hasLinkedChildren = childHasLinked;
      if (childHasLinked) anyLinked = true;
    }
    return anyLinked;
  };
  flattenToc(rawToc);

  flatEntries.sort((a, b) =>
    a.spinePos !== b.spinePos
      ? a.spinePos - b.spinePos
      : a.anchorPos !== b.anchorPos
        ? a.anchorPos - b.anchorPos
        : a.preOrder - b.preOrder,
  );

  // Assign each linked TOC entry its [start, spanEnd) boundary.
  const claimedLeafStarts = new Set<string>();
  for (let i = 0; i < flatEntries.length; i++) {
    const current = flatEntries[i];
    if (!current) continue;
    if (current.hasLinkedChildren) {
      const next = flatEntries[i + 1];
      current.spanEnd = next ? { spinePos: next.spinePos, anchorPos: next.anchorPos } : null;
    } else {
      const startKey = `${current.spinePos}:${current.anchorPos}`;
      if (claimedLeafStarts.has(startKey)) {
        current.skippedDuplicate = true;
        current.spanEnd = { spinePos: current.spinePos, anchorPos: current.anchorPos };
        continue;
      }
      claimedLeafStarts.add(startKey);
      let nextBoundary: SpanBoundary | null = null;
      for (let j = i + 1; j < flatEntries.length; j++) {
        const candidate = flatEntries[j];
        if (!candidate) continue;
        if (
          candidate.spinePos > current.spinePos ||
          (candidate.spinePos === current.spinePos && candidate.anchorPos > current.anchorPos)
        ) {
          nextBoundary = { spinePos: candidate.spinePos, anchorPos: candidate.anchorPos };
          break;
        }
      }
      current.spanEnd = nextBoundary;
    }
  }

  const boundariesBySpine = new Map<number, Set<number>>();
  for (const entry of flatEntries) {
    const boundaries = boundariesBySpine.get(entry.spinePos) ?? new Set<number>();
    boundaries.add(entry.anchorPos);
    boundariesBySpine.set(entry.spinePos, boundaries);
  }
  const segmentsBySpine = new Map<number, Map<number, HastNode[]>>();
  const renderFile = async (spinePos: number, from: number, to: number | null) => {
    const spineEntry = effectiveSpine[spinePos];
    const parsed = spineEntry ? getParsed(spineEntry.entryPath) : null;
    if (!spineEntry || !parsed) return "";
    let segments = segmentsBySpine.get(spinePos);
    if (!segments) {
      segments = partitionBody(
        parsed.body,
        parsed.anchorOrder,
        boundariesBySpine.get(spinePos) ?? new Set(),
      );
      segmentsBySpine.set(spinePos, segments);
    }
    const picked = [...segments].flatMap(([key, nodes]) =>
      key >= from && (to === null || key < to) ? nodes : [],
    );
    return renderHastToMarkdown(picked, spineEntry.entryPath, images);
  };

  const renderSpan = async (
    startSpine: number,
    startAnchor: number,
    end: SpanBoundary | null,
  ): Promise<string> => {
    if (
      end !== null &&
      (end.spinePos < startSpine || (end.spinePos === startSpine && end.anchorPos <= startAnchor))
    ) {
      return "";
    }

    const chunks: string[] = [];
    const lastIndex =
      end === null
        ? effectiveSpine.length - 1
        : end.anchorPos > 0
          ? end.spinePos
          : end.spinePos - 1;

    for (let k = startSpine; k <= lastIndex; k++) {
      const spineEntry = effectiveSpine[k];
      if (!spineEntry) continue;
      if (k > startSpine && (!spineEntry.linear || spineEntry.isNav)) continue;
      const sliceStart = k === startSpine ? startAnchor : 0;
      const sliceEnd = end !== null && k === end.spinePos ? end.anchorPos : null;
      const md = await renderFile(k, sliceStart, sliceEnd);
      if (hasReadableContent(md)) chunks.push(md);
    }

    return chunks.join("\n\n").trim();
  };

  let chapterCounter = 0;
  const buildTocNodes = async (items: readonly RawTocItem[]): Promise<EpubNode[]> => {
    const result: EpubNode[] = [];
    for (const item of items) {
      const title = sanitizeTitle(item.label, `Section ${++chapterCounter}`);
      const flat = flatByItem.get(item);

      if (item.children.length > 0) {
        const folderChildren: EpubNode[] = [];
        if (flat && !flat.skippedDuplicate) {
          const markdown = await renderSpan(flat.spinePos, flat.anchorPos, flat.spanEnd);
          if (hasReadableContent(markdown)) {
            folderChildren.push({ kind: "chapter", title, markdown });
          }
        }
        const nested = await buildTocNodes(item.children);
        folderChildren.push(...nested);
        if (folderChildren.length > 0) {
          result.push({ kind: "folder", title, children: folderChildren });
        }
      } else if (flat && !flat.skippedDuplicate) {
        const markdown = await renderSpan(flat.spinePos, flat.anchorPos, flat.spanEnd);
        if (hasReadableContent(markdown)) {
          result.push({ kind: "chapter", title, markdown });
        }
      }
    }
    return result;
  };

  const nodes: EpubNode[] = [];

  if (flatEntries.length > 0) {
    // Linear front matter before the first TOC entry, including the head of its own file.
    const first = flatEntries[0];
    for (let k = 0; first && k <= first.spinePos; k++) {
      const entry = effectiveSpine[k];
      if (!entry?.linear || entry.isNav) continue;
      const head = k === first.spinePos;
      if (head && first.anchorPos === 0) break;
      const markdown = await renderFile(k, 0, head ? first.anchorPos : null);
      if (!hasReadableContent(markdown)) continue;
      const fallbackTitle =
        entry.isCover || isImageOnlyMarkdown(markdown) ? "Cover" : "Front Matter";
      // A file's <title> names all of it, not the part before its first TOC anchor.
      const headTitle = head ? null : getParsed(entry.entryPath)?.headTitle;
      const inferredTitle = firstHeadingOf(markdown) ?? headTitle ?? fallbackTitle;
      nodes.push({
        kind: "chapter",
        title: sanitizeTitle(inferredTitle, fallbackTitle),
        markdown,
      });
    }

    const tocNodes = await buildTocNodes(rawToc);
    nodes.push(...tocNodes);
  }

  // Fallback to spine if TOC is missing or produced no chapters.
  const emitSpineFallback = async (includeNav: boolean, includeNonLinear: boolean) => {
    for (const [index, entry] of effectiveSpine.entries()) {
      if (!includeNonLinear && !entry.linear) continue;
      if (!includeNav && entry.isNav) continue;
      const markdown = await renderFile(index, 0, null);
      if (!hasReadableContent(markdown)) continue;
      const fallbackTitle =
        entry.isCover || isImageOnlyMarkdown(markdown) ? "Cover" : `Part ${index + 1}`;
      const inferredTitle =
        firstHeadingOf(markdown) ?? getParsed(entry.entryPath)?.headTitle ?? fallbackTitle;
      nodes.push({
        kind: "chapter",
        title: sanitizeTitle(inferredTitle, fallbackTitle),
        markdown,
      });
    }
  };

  if (nodes.length === 0) await emitSpineFallback(false, false);
  if (nodes.length === 0) await emitSpineFallback(true, false);
  if (nodes.length === 0) await emitSpineFallback(true, true);
  if (nodes.length === 0) {
    throw new ConversionRefused("no_text", "The EPUB has no text.");
  }

  // Inflate referenced images once and build ExtractedImage records.
  const referencedImages = images.entries();
  const imageFiles = inflateBinary(bytes, new Set(referencedImages.map((img) => img.archivePath)));
  const extractedImages: ExtractedImage[] = [];
  for (const img of referencedImages) {
    const data = imageFiles[img.archivePath];
    if (!data) continue;
    extractedImages.push({
      name: img.name,
      bytes: data,
      mimeType: img.mimeType,
      sha256: createHash("sha256").update(data).digest("hex"),
    });
  }

  const bookTitle = opf.title
    ? sanitizeTitle(opf.title, options.fallbackTitle ?? "Untitled")
    : options.fallbackTitle
      ? sanitizeTitle(options.fallbackTitle, "Untitled")
      : null;

  return {
    title: opf.title ? sanitizeTitle(opf.title, options.fallbackTitle ?? "Untitled") : null,
    nodes,
    images: extractedImages,
    combinedMarkdown: buildCombinedMarkdown(bookTitle, nodes),
  };
}
