import { createHash } from "node:crypto";
import path from "node:path";
import { type Unzipped, unzipSync } from "fflate";
import { Parser } from "htmlparser2";
import rehypeParse from "rehype-parse";
import rehypeRemark from "rehype-remark";
import remarkGfm from "remark-gfm";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import type { ExtractedImage } from "../docx/types.js";
import { CONVERSION_LIMITS, ConversionRefused } from "../text/limits.js";
import type { ConvertEpubOptions, ConvertedEpub, EpubNode } from "./types.js";

const { epub: LIMITS } = CONVERSION_LIMITS;
const ENTITY_DECLARATION = /<!ENTITY/i;
const CONTENT_TYPES = new Set(["application/xhtml+xml", "text/html"]);
const DROPPED_TAGS = new Set(["head", "script", "style", "audio", "video", "iframe", "noscript"]);
const EXTERNAL_HREF = /^(?:https?:|mailto:)/i;
const SCHEME_PREFIX = /^[a-z][a-z\d+.-]*:/i;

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

type OpfPackage = {
  title: string | null;
  manifestById: Map<string, ManifestItem>;
  manifestByPath: Map<string, ManifestItem>;
  spineIds: string[];
  spineTocId: string | null;
};

type RawTocItem = {
  label: string;
  entryPath: string | null;
  fragment: string | null;
  children: RawTocItem[];
};

function listEntries(bytes: Uint8Array): Set<string> {
  const names = new Set<string>();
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
        return false;
      },
    });
  } catch (error) {
    if (error instanceof ConversionRefused) throw error;
    throw new ConversionRefused("unreadable", "The file is not a readable EPUB archive.");
  }
  return names;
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

function xmlText(data: Uint8Array): string {
  const text = new TextDecoder("utf-8").decode(data);
  if (ENTITY_DECLARATION.test(text))
    throw new ConversionRefused("hostile", "The EPUB declares XML entities, which are refused.");
  return text;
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
  const trimmed = rawHref.trim();
  const withoutHash = trimmed.split("#")[0] ?? "";
  const withoutQuery = withoutHash.split("?")[0] ?? "";
  if (SCHEME_PREFIX.test(withoutQuery)) return null;
  const decoded = safeDecode(withoutQuery);
  if (!decoded) {
    const normalizedSelf = path.posix.normalize(from);
    return normalizedSelf === ".." || normalizedSelf.startsWith("../") ? null : normalizedSelf;
  }
  const normalized = decoded.startsWith("/")
    ? path.posix.normalize(decoded.slice(1))
    : path.posix.normalize(
        path.posix.dirname(from) === "."
          ? decoded
          : path.posix.join(path.posix.dirname(from), decoded),
      );
  if (!normalized || normalized === "." || normalized === ".." || normalized.startsWith("../")) {
    return null;
  }
  return normalized;
}

function resolveTarget(
  from: string,
  rawHref: string,
  knownEntries: ReadonlySet<string>,
): { entryPath: string | null; fragment: string | null } {
  const trimmed = rawHref.trim();
  if (!trimmed) return { entryPath: null, fragment: null };
  const hashIndex = trimmed.indexOf("#");
  const rawFragment = hashIndex >= 0 ? safeDecode(trimmed.slice(hashIndex + 1)).trim() : "";
  const fragment = rawFragment.length > 0 ? rawFragment : null;
  const resolved = resolveEntry(from, trimmed);
  if (!resolved || !knownEntries.has(resolved)) return { entryPath: null, fragment: null };
  return { entryPath: resolved, fragment };
}

function parseContainer(xml: string): string | null {
  let rootfile: string | null = null;
  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (name === "rootfile" && rootfile === null && attribs["full-path"]) {
          rootfile = attribs["full-path"];
        }
      },
    },
    { xmlMode: true },
  );
  parser.write(xml);
  parser.end();
  return rootfile;
}

function parseOpf(xml: string, packagePath: string): OpfPackage {
  const manifestById = new Map<string, ManifestItem>();
  const manifestByPath = new Map<string, ManifestItem>();
  const spineIds: string[] = [];
  let spineTocId: string | null = null;
  let title: string | null = null;
  let titleDepth = 0;
  let titleText = "";

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (titleDepth > 0) {
          titleDepth++;
        } else if ((name === "dc:title" || name === "title") && title === null) {
          titleDepth = 1;
          titleText = "";
        } else if (name === "item") {
          const id = attribs.id ?? "";
          const href = attribs.href ?? "";
          const type = (attribs["media-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
          const properties = new Set(
            (attribs.properties ?? "")
              .split(/\s+/)
              .map((token) => token.trim())
              .filter(Boolean),
          );
          const entryPath = href ? resolveEntry(packagePath, href) : null;
          const item: ManifestItem = { id, href, entryPath, type, properties };
          if (id) manifestById.set(id, item);
          if (entryPath && !manifestByPath.has(entryPath)) manifestByPath.set(entryPath, item);
        } else if (name === "spine") {
          if (attribs.toc) spineTocId = attribs.toc;
        } else if (name === "itemref") {
          if (attribs.idref) spineIds.push(attribs.idref);
        }
      },
      ontext(data) {
        if (titleDepth > 0) titleText += data;
      },
      onclosetag() {
        if (titleDepth > 0 && --titleDepth === 0) {
          const cleaned = titleText.trim().replace(/\s+/g, " ");
          if (cleaned) title = cleaned;
        }
      },
    },
    { xmlMode: true },
  );
  parser.write(xml);
  parser.end();

  return { title, manifestById, manifestByPath, spineIds, spineTocId };
}

function parseEpub3Nav(
  xhtml: string,
  navPath: string,
  knownEntries: ReadonlySet<string>,
): RawTocItem[] {
  const parseNavMatching = (matchTocOnly: boolean): RawTocItem[] => {
    const roots: RawTocItem[] = [];
    let navDepth = 0;
    let foundNav = false;
    const liStack: { item: RawTocItem; olDepth: number; inLabel: boolean }[] = [];
    let currentOlDepth = 0;

    const parser = new Parser(
      {
        onopentag(name, attribs) {
          const lower = name.toLowerCase();
          if (navDepth > 0) {
            navDepth++;
            if (lower === "ol") {
              currentOlDepth++;
            } else if (lower === "li") {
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
            } else if (lower === "a" || lower === "span") {
              const current = liStack.at(-1);
              if (current && current.olDepth === currentOlDepth && !current.item.label.trim()) {
                current.inLabel = true;
                if (lower === "a" && attribs.href && !current.item.entryPath) {
                  const target = resolveTarget(navPath, attribs.href, knownEntries);
                  current.item.entryPath = target.entryPath;
                  current.item.fragment = target.fragment;
                }
              }
            }
          } else if (!foundNav && lower === "nav") {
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
          const lower = name.toLowerCase();
          if (lower === "a" || lower === "span") {
            const current = liStack.at(-1);
            if (current && current.olDepth === currentOlDepth) current.inLabel = false;
          } else if (lower === "li") {
            const popped = liStack.pop();
            if (popped) popped.item.label = popped.item.label.trim().replace(/\s+/g, " ");
          } else if (lower === "ol") {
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

function parseNcx(xml: string, ncxPath: string, knownEntries: ReadonlySet<string>): RawTocItem[] {
  const roots: RawTocItem[] = [];
  let inNavMap = false;
  let inNavLabel = false;
  let inText = false;
  const stack: RawTocItem[] = [];

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        const lower = name.toLowerCase();
        if (lower === "navmap") {
          inNavMap = true;
        } else if (inNavMap && lower === "navpoint") {
          const item: RawTocItem = { label: "", entryPath: null, fragment: null, children: [] };
          const parent = stack.at(-1);
          if (parent) parent.children.push(item);
          else roots.push(item);
          stack.push(item);
        } else if (inNavMap && lower === "navlabel") {
          inNavLabel = true;
        } else if (inNavLabel && lower === "text") {
          inText = true;
        } else if (inNavMap && lower === "content" && attribs.src) {
          const current = stack.at(-1);
          if (current && !current.entryPath) {
            const target = resolveTarget(ncxPath, attribs.src, knownEntries);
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
        const lower = name.toLowerCase();
        if (lower === "text") {
          inText = false;
        } else if (lower === "navlabel") {
          inNavLabel = false;
        } else if (lower === "navpoint") {
          const popped = stack.pop();
          if (popped) popped.label = popped.label.trim().replace(/\s+/g, " ");
        } else if (lower === "navmap") {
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

function splitBodyByFragments(
  body: HastNode,
  wantedFragments: ReadonlySet<string>,
): Map<string, HastNode[]> {
  const containsWanted = new WeakMap<HastNode, boolean>();
  const mark = (node: HastNode): boolean => {
    let descendantHas = false;
    for (const child of node.children ?? []) {
      const childId = getElementId(child);
      const childContains = mark(child);
      if ((childId !== null && wantedFragments.has(childId)) || childContains) {
        descendantHas = true;
      }
    }
    containsWanted.set(node, descendantHas);
    return descendantHas;
  };
  mark(body);

  const buckets = new Map<string, HastNode[]>();
  const pushNode = (key: string, node: HastNode) => {
    const list = buckets.get(key);
    if (list) list.push(node);
    else buckets.set(key, [node]);
  };

  let current = "";
  const visit = (node: HastNode) => {
    const id = getElementId(node);
    if (id !== null && wantedFragments.has(id)) {
      current = id;
      if (!buckets.has(current)) buckets.set(current, []);
    }
    if (containsWanted.get(node)) {
      for (const child of node.children ?? []) visit(child);
    } else {
      pushNode(current, node);
    }
  };

  for (const child of body.children ?? []) visit(child);
  return buckets;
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

interface ImageRegistry {
  register(chapterPath: string, rawSrc: string): string | null;
  entries(): readonly { archivePath: string; name: string; mimeType: string }[];
}

function createImageRegistry(
  knownEntries: ReadonlySet<string>,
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
      if (!resolved || !knownEntries.has(resolved)) return null;
      const existing = byArchivePath.get(resolved);
      if (existing) return folder ? `${folder}/${existing.name}` : existing.name;

      const manifestMime = manifestByPath.get(resolved)?.type ?? "";
      const rawExt = path.posix.extname(resolved).replace(/^\./, "").toLowerCase();
      const ext = MIME_TO_EXT[manifestMime] ?? (rawExt === "jpeg" ? "jpg" : rawExt || "png");
      const mimeType = manifestMime.startsWith("image/")
        ? manifestMime
        : (EXT_TO_MIME[ext] ?? "application/octet-stream");
      const name = `${imagePrefix}image-${ordered.length + 1}.${ext}`;
      const record = { archivePath: resolved, name, mimeType };
      byArchivePath.set(resolved, record);
      ordered.push(record);
      return folder ? `${folder}/${name}` : name;
    },
    entries: () => ordered,
  };
}

function transformEpubHast(node: HastNode, chapterPath: string, images: ImageRegistry): HastNode[] {
  if (node.type === "comment" || node.type === "doctype") return [];
  if (node.type === "element") {
    const tag = node.tagName ?? "";
    if (DROPPED_TAGS.has(tag)) return [];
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

function collectTocTargets(
  items: readonly RawTocItem[],
  fragmentsByPath: Map<string, Set<string>>,
  allPaths: Set<string>,
): void {
  for (const item of items) {
    if (item.entryPath) {
      allPaths.add(item.entryPath);
      if (item.fragment) {
        let set = fragmentsByPath.get(item.entryPath);
        if (!set) {
          set = new Set();
          fragmentsByPath.set(item.entryPath, set);
        }
        set.add(item.fragment);
      }
    }
    collectTocTargets(item.children, fragmentsByPath, allPaths);
  }
}

function firstHeadingOf(markdown: string): string | null {
  const match = markdown.match(/^#{1,6}\s+(.+)$/m);
  return match?.[1]?.trim() || null;
}

function hasReadableContent(markdown: string): boolean {
  return /\S/.test(markdown);
}

function buildCombinedMarkdown(title: string | null, nodes: readonly EpubNode[]): string {
  const parts: string[] = [];
  if (title) parts.push(`# ${title}`);

  const append = (items: readonly EpubNode[], depth: number) => {
    const hashes = "#".repeat(Math.min(depth, 6));
    for (const node of items) {
      if (node.kind === "folder") {
        parts.push(`${hashes} ${node.title}`);
        append(node.children, depth + 1);
      } else {
        const startsWithHeading = /^#{1,6}\s/.test(node.markdown);
        parts.push(
          startsWithHeading ? node.markdown : `${hashes} ${node.title}\n\n${node.markdown}`,
        );
      }
    }
  };

  append(nodes, 2);
  return parts.join("\n\n").trim();
}

export async function convertEpub(
  bytes: Uint8Array,
  options: ConvertEpubOptions,
): Promise<ConvertedEpub> {
  const knownEntries = listEntries(bytes);
  const containerData = inflateText(bytes, new Set(["META-INF/container.xml"]))[
    "META-INF/container.xml"
  ];
  if (!containerData) throw new ConversionRefused("unreadable", "The EPUB has no container.xml.");

  const rawPackagePath = parseContainer(xmlText(containerData));
  const packagePath = rawPackagePath ? resolveEntry("", rawPackagePath) : null;
  if (!packagePath || !knownEntries.has(packagePath)) {
    throw new ConversionRefused("unreadable", "The EPUB names no package file.");
  }

  const packageData = inflateText(bytes, new Set([packagePath]))[packagePath];
  if (!packageData) throw new ConversionRefused("unreadable", "The EPUB package file is missing.");
  const opf = parseOpf(xmlText(packageData), packagePath);

  const spineItems: ManifestItem[] = [];
  const seenSpinePaths = new Set<string>();
  for (const idref of opf.spineIds) {
    const item = opf.manifestById.get(idref);
    if (
      !item ||
      !CONTENT_TYPES.has(item.type) ||
      !item.entryPath ||
      !knownEntries.has(item.entryPath)
    ) {
      continue;
    }
    if (seenSpinePaths.has(item.entryPath)) continue;
    seenSpinePaths.add(item.entryPath);
    spineItems.push(item);
  }

  // Locate EPUB 3 nav and EPUB 2 NCX for TOC parsing.
  const navItem = [...opf.manifestById.values()].find(
    (item) => item.properties.has("nav") && item.entryPath && knownEntries.has(item.entryPath),
  );
  const ncxItem =
    (opf.spineTocId ? opf.manifestById.get(opf.spineTocId) : undefined) ??
    [...opf.manifestById.values()].find(
      (item) =>
        item.type === "application/x-dtbncx+xml" &&
        item.entryPath &&
        knownEntries.has(item.entryPath),
    );

  const tocFilePaths = new Set<string>();
  if (navItem?.entryPath) tocFilePaths.add(navItem.entryPath);
  if (ncxItem?.entryPath) tocFilePaths.add(ncxItem.entryPath);
  const tocFiles = inflateText(bytes, tocFilePaths);

  let rawToc: RawTocItem[] = [];
  const navData = navItem?.entryPath ? tocFiles[navItem.entryPath] : undefined;
  if (navItem?.entryPath && navData) {
    rawToc = parseEpub3Nav(xmlText(navData), navItem.entryPath, knownEntries);
  }
  const ncxData = ncxItem?.entryPath ? tocFiles[ncxItem.entryPath] : undefined;
  if (rawToc.length === 0 && ncxItem?.entryPath && ncxData) {
    rawToc = parseNcx(xmlText(ncxData), ncxItem.entryPath, knownEntries);
  }

  const fragmentsByPath = new Map<string, Set<string>>();
  const neededContentPaths = new Set<string>(
    spineItems.flatMap((item) => (item.entryPath ? [item.entryPath] : [])),
  );
  collectTocTargets(rawToc, fragmentsByPath, neededContentPaths);

  if (neededContentPaths.size === 0) {
    throw new ConversionRefused("no_text", "The EPUB has no text.");
  }

  const contentFiles = inflateText(bytes, neededContentPaths);
  const images = createImageRegistry(
    knownEntries,
    opf.manifestByPath,
    options.imageFolder,
    options.imagePrefix ?? "",
  );

  // Parse each XHTML file once and cache its HAST body, head title, and fragment buckets.
  type ParsedChapterFile = {
    body: HastNode;
    headTitle: string | null;
    buckets: Map<string, HastNode[]> | null;
  };
  const parsedFiles = new Map<string, ParsedChapterFile>();
  const getParsed = (entryPath: string): ParsedChapterFile | null => {
    const existing = parsedFiles.get(entryPath);
    if (existing) return existing;
    const data = contentFiles[entryPath];
    if (!data) return null;
    const root = htmlParser.parse(xmlText(data)) as unknown as HastNode;
    const body = findBody(root);
    const headTitle = extractHeadTitle(root);
    const wanted = fragmentsByPath.get(entryPath);
    const rawBuckets = wanted && wanted.size > 0 ? splitBodyByFragments(body, wanted) : null;
    const buckets =
      rawBuckets && wanted && [...wanted].some((id) => rawBuckets.has(id)) ? rawBuckets : null;
    const parsed: ParsedChapterFile = { body, headTitle, buckets };
    parsedFiles.set(entryPath, parsed);
    return parsed;
  };

  const renderedCache = new Map<string, string>();
  const renderSection = async (entryPath: string, fragment: string | null): Promise<string> => {
    const key = `${entryPath}#${fragment ?? ""}`;
    const cached = renderedCache.get(key);
    if (cached !== undefined) return cached;
    const parsed = getParsed(entryPath);
    if (!parsed) {
      renderedCache.set(key, "");
      return "";
    }
    let nodesToRender: HastNode[];
    if (parsed.buckets) {
      if (fragment !== null) {
        nodesToRender = parsed.buckets.get(fragment) ?? [];
      } else {
        // When a file is split by fragments, a fragmentless reference gets the intro before the first fragment.
        nodesToRender = parsed.buckets.get("") ?? [];
      }
    } else {
      nodesToRender = parsed.body.children ?? [];
    }
    const markdown = await renderHastToMarkdown(nodesToRender, entryPath, images);
    renderedCache.set(key, markdown);
    return markdown;
  };

  const coveredPaths = new Set<string>();
  const emittedSections = new Set<string>();
  let chapterCounter = 0;

  const targetKey = (entryPath: string, fragment: string | null) =>
    `${entryPath}#${fragment ?? ""}`;

  const buildTocNodes = async (items: readonly RawTocItem[]): Promise<EpubNode[]> => {
    const result: EpubNode[] = [];
    for (const item of items) {
      const title = sanitizeTitle(item.label, `Section ${++chapterCounter}`);
      if (item.children.length > 0) {
        const firstChild = item.children[0];
        const sameAsFirstChild =
          item.entryPath !== null &&
          firstChild !== undefined &&
          firstChild.entryPath === item.entryPath &&
          firstChild.fragment === item.fragment;

        const folderChildren: EpubNode[] = [];
        if (item.entryPath && !sameAsFirstChild) {
          const secKey = targetKey(item.entryPath, item.fragment);
          if (!emittedSections.has(secKey)) {
            const markdown = await renderSection(item.entryPath, item.fragment);
            if (hasReadableContent(markdown)) {
              coveredPaths.add(item.entryPath);
              emittedSections.add(secKey);
              folderChildren.push({ kind: "chapter", title, markdown });
            }
          }
        }
        const nested = await buildTocNodes(item.children);
        folderChildren.push(...nested);

        if (folderChildren.length > 0) {
          result.push({ kind: "folder", title, children: folderChildren });
        } else if (item.entryPath) {
          // If all children were empty, fall back to emitting the parent itself if it has content.
          const secKey = targetKey(item.entryPath, item.fragment);
          if (!emittedSections.has(secKey)) {
            const markdown = await renderSection(item.entryPath, item.fragment);
            if (hasReadableContent(markdown)) {
              coveredPaths.add(item.entryPath);
              emittedSections.add(secKey);
              result.push({ kind: "chapter", title, markdown });
            }
          }
        }
      } else if (item.entryPath) {
        const secKey = targetKey(item.entryPath, item.fragment);
        if (emittedSections.has(secKey)) continue;
        const markdown = await renderSection(item.entryPath, item.fragment);
        if (hasReadableContent(markdown)) {
          coveredPaths.add(item.entryPath);
          emittedSections.add(secKey);
          result.push({ kind: "chapter", title, markdown });
        }
      }
    }
    return result;
  };

  const nodes = await buildTocNodes(rawToc);

  // Append unindexed spine items in spine order (excluding pure nav pages unless it's the only content).
  const appendUnindexedSpine = async (includeNav: boolean) => {
    for (const [index, item] of spineItems.entries()) {
      const entryPath = item.entryPath;
      if (!entryPath || coveredPaths.has(entryPath)) continue;
      if (!includeNav && item.properties.has("nav")) continue;
      const parsed = getParsed(entryPath);
      if (!parsed) continue;
      const markdown = await renderHastToMarkdown(parsed.body.children ?? [], entryPath, images);
      if (!hasReadableContent(markdown)) continue;
      coveredPaths.add(entryPath);
      const inferredTitle = firstHeadingOf(markdown) ?? parsed.headTitle ?? `Part ${index + 1}`;
      nodes.push({
        kind: "chapter",
        title: sanitizeTitle(inferredTitle, `Part ${index + 1}`),
        markdown,
      });
    }
  };

  await appendUnindexedSpine(false);
  if (nodes.length === 0) {
    await appendUnindexedSpine(true);
  }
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
