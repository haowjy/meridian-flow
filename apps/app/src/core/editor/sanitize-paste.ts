import { flattenDom, NESTING_DATA_ATTRIBUTES } from "./extensions/nesting/nesting-clipboard";
import { clipboardRemoteSource, REMOTE_SRC_ATTRIBUTE } from "./images/remote-image";
import {
  classifyLinkTarget,
  clipboardLinkAddress,
  clipboardLinkProject,
  clipboardLinkRef,
  clipboardPictureRef,
  clipboardUploadRef,
  internalClipboardTarget,
  LINK_ADDRESS_ATTRIBUTE,
  LINK_PROJECT_ATTRIBUTE,
  LINK_REF_ATTRIBUTE,
  normalizeLinkHref,
} from "./links";

const DANGEROUS_ELEMENTS = new Set(["script", "style", "iframe", "embed", "object", "form"]);

const ELEMENT_NAMES = new Map<string, string>([
  ["p", "p"],
  ["div", "p"],
  ["br", "br"],
  ["b", "strong"],
  ["strong", "strong"],
  ["i", "em"],
  ["em", "em"],
  ["a", "a"],
  ["h1", "h1"],
  ["h2", "h2"],
  ["h3", "h3"],
  ["h4", "h4"],
  ["h5", "h5"],
  ["h6", "h6"],
  ["pre", "pre"],
  ["code", "code"],
  ["table", "table"],
  ["thead", "thead"],
  ["tbody", "tbody"],
  ["tfoot", "tfoot"],
  ["tr", "tr"],
  ["th", "th"],
  ["td", "td"],
  ["hr", "hr"],
  ["img", "img"],
  ["figure", "figure"],
  ["figcaption", "figcaption"],
]);

const EXPLICIT_URI_SCHEME = /^[a-z][a-z\d+.-]*:/i;

export function sanitizePastedHTML(html: string): string {
  const parser = new DOMParser();
  const source = parser.parseFromString(html, "text/html");
  const output = document.implementation.createHTMLDocument("");

  flattenDom(source.body);
  appendSanitizedChildren(source.body, output.body, output);
  return output.body.innerHTML;
}

function appendSanitizedChildren(source: Node, target: Node, output: Document): void {
  for (const child of source.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      target.appendChild(output.createTextNode(child.textContent ?? ""));
      continue;
    }
    if (!(child instanceof Element)) continue;

    const sourceName = child.localName.toLowerCase();
    if (DANGEROUS_ELEMENTS.has(sourceName)) continue;

    const commentId =
      sourceName === "span" ? commentSpanId(child.getAttribute("data-comment-id")) : null;
    const composerSkill = sourceName === "span" ? child.getAttribute("data-composer-skill") : null;
    const isInlineComment = sourceName === "span" && child.hasAttribute("data-inline-comment");
    const isCommentBlock = sourceName === "div" && child.hasAttribute("data-comment-block");
    const outputName = internalClipboardTarget(child.getAttribute("data-meridian-link"))
      ? "a"
      : commentId || composerSkill || isInlineComment
        ? "span"
        : isCommentBlock
          ? "div"
          : declaresNormalWeight(child)
            ? undefined
            : ELEMENT_NAMES.get(sourceName);
    if (!outputName) {
      appendSanitizedChildren(child, target, output);
      continue;
    }

    const clean = output.createElement(outputName);
    if (outputName === "a") copyLinkHref(child, clean);
    if (outputName === "span" && commentId) clean.setAttribute("data-comment-id", commentId);
    if (outputName === "span" && composerSkill)
      clean.setAttribute("data-composer-skill", composerSkill);
    if (outputName === "span" && isInlineComment) {
      clean.setAttribute("data-inline-comment", "");
      copyCommentSyntax(child, clean);
    }
    if (outputName === "div" && isCommentBlock) {
      clean.setAttribute("data-comment-block", "");
      copyCommentSyntax(child, clean);
    }
    if (outputName === "img" && !copyImageAttributes(child, clean)) continue;
    if (outputName === "figure") copyFigureAttributes(child, clean);
    copyNesting(child, clean);
    copyBlockId(child, clean);

    appendSanitizedChildren(child, clean, output);
    target.appendChild(clean);
  }
}

/**
 * A bold element whose own style says it is not bold. Google Docs wraps its whole clipboard in
 * `<b style="font-weight:normal">`, and reading that as bold makes every pasted word bold.
 */
function declaresNormalWeight(element: Element): boolean {
  if (element.localName !== "b" && element.localName !== "strong") return false;
  const weight = (element as HTMLElement).style?.fontWeight;
  return weight === "normal" || weight === "400";
}

const NESTING_VALUES: Record<string, RegExp> = {
  "data-path": /^[-|>]{1,64}$/,
  "data-kind": /^ordered$/,
  "data-marker": /^(item|todo|done)$/,
  "data-start": /^\d{1,9}$/,
};

function copyNesting(source: Element, target: Element): void {
  for (const name of NESTING_DATA_ATTRIBUTES) {
    const value = source.getAttribute(name);
    if (value !== null && NESTING_VALUES[name]?.test(value)) target.setAttribute(name, value);
  }
}

function copyBlockId(source: Element, target: Element): void {
  const id = source.getAttribute("data-block-id");
  if (id !== null && /^[0-9A-Za-z]{10}$/.test(id)) target.setAttribute("data-block-id", id);
}

const COMMENT_ID_PATTERN = /^[0-9A-Za-z_-]{1,128}$/;

function commentSpanId(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return COMMENT_ID_PATTERN.test(trimmed) ? trimmed : null;
}

function copyCommentSyntax(source: Element, target: Element): void {
  const syntax = source.getAttribute("data-comment-syntax");
  if (syntax === "html" || syntax === "obsidian") {
    target.setAttribute("data-comment-syntax", syntax);
  }
}

function copyLinkHref(source: Element, target: Element): void {
  const internal = internalClipboardTarget(source.getAttribute("data-meridian-link"));
  if (internal) {
    target.setAttribute("data-meridian-link", internal);
    copyRecordedTarget(source, target, clipboardLinkRef);
    return;
  }
  const rawHref = source.getAttribute("href");
  if (rawHref === null) return;
  const href = normalizeLinkHref(withoutAsciiControls(rawHref));
  if (href) target.setAttribute("href", href);
}

function copyRecordedTarget(
  source: Element,
  target: Element,
  readRef: (value: string | null) => string | null,
): string | null {
  const address = clipboardLinkAddress(source.getAttribute(LINK_ADDRESS_ATTRIBUTE));
  if (address) target.setAttribute(LINK_ADDRESS_ATTRIBUTE, address);
  const ref = readRef(source.getAttribute(LINK_REF_ATTRIBUTE));
  const project = clipboardLinkProject(source.getAttribute(LINK_PROJECT_ATTRIBUTE));
  if (ref && project && (address || clipboardUploadRef(ref))) {
    target.setAttribute(LINK_REF_ATTRIBUTE, ref);
    target.setAttribute(LINK_PROJECT_ATTRIBUTE, project);
  }
  return address;
}

function copyImageAttributes(source: Element, target: Element): boolean {
  const address = copyRecordedTarget(source, target, clipboardPictureRef);
  const remote = clipboardRemoteSource(source.getAttribute(REMOTE_SRC_ATTRIBUTE));
  if (remote) target.setAttribute(REMOTE_SRC_ATTRIBUTE, remote);
  const recordedUpload = !address && target.hasAttribute(LINK_REF_ATTRIBUTE);
  if (!recordedUpload && !remote) {
    const rawSrc = source.getAttribute("src");
    if (!address && rawSrc === null) return false;
    const src = address ?? rawSrc?.trim() ?? "";
    if (!address && !isSafeImageSrc(src)) return false;
    target.setAttribute("src", src);
  }
  for (const attribute of ["alt", "title"] as const) {
    const value = source.getAttribute(attribute);
    if (value !== null) target.setAttribute(attribute, value);
  }
  return true;
}

function copyFigureAttributes(source: Element, target: Element): void {
  if (source.getAttribute("data-type") !== "figure") return;
  target.setAttribute("data-type", "figure");
  const label = source.getAttribute("data-label");
  if (label) target.setAttribute("data-label", label);
}

function isSafeImageSrc(src: string): boolean {
  if (!src || withoutAsciiControls(src) !== src) return false;
  if (/^data:/i.test(src)) return /^data:image\/[a-z\d.+-]+(?:;[^,]*)?,/i.test(src);
  if (src.startsWith("//")) return true;
  if (!EXPLICIT_URI_SCHEME.test(src)) return true;
  if (classifyLinkTarget(src)?.kind === "address") return true;

  try {
    const url = new URL(src);
    return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}

function withoutAsciiControls(value: string): string {
  let clean = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint > 31 && codePoint !== 127) clean += character;
  }
  return clean;
}
