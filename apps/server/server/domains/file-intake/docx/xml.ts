import { DOMParser } from "@xmldom/xmldom";

const ELEMENT_NODE = 1;
const DISALLOWED_XML = /<!(?:DOCTYPE|ENTITY)\b/i;

export function assertSafeXml(xml: string, partName: string): void {
  // ECMA-376 forbids DTDs in OOXML; rejecting them up front prevents entity expansion attacks.
  if (DISALLOWED_XML.test(xml)) {
    throw new Error(`Disallowed XML declaration in ${partName}`);
  }
}

export function parseXml(xml: string, partName: string): Document {
  assertSafeXml(xml, partName);
  const parser = new DOMParser({
    errorHandler: {
      warning() {},
      error(msg: unknown) {
        throw new Error(`Malformed XML in ${partName}: ${String(msg)}`);
      },
      fatalError(msg: unknown) {
        throw new Error(`Malformed XML in ${partName}: ${String(msg)}`);
      },
    },
  });
  const doc = parser.parseFromString(xml, "application/xml");
  if (!doc.documentElement) {
    throw new Error(`Empty XML document in ${partName}`);
  }
  return doc;
}

export function localNameOf(node: Node): string {
  const el = node as Element;
  if (el.localName) return el.localName;
  const name = node.nodeName;
  const colon = name.indexOf(":");
  return colon >= 0 ? name.slice(colon + 1) : name;
}

export function isElement(node: Node): node is Element {
  return node.nodeType === ELEMENT_NODE;
}

export function childElements(parent: Node): Element[] {
  const out: Element[] = [];
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (isElement(child)) out.push(child);
  }
  return out;
}

export function firstChild(parent: Node, localName: string): Element | null {
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (isElement(child) && localNameOf(child) === localName) return child;
  }
  return null;
}

export function findDescendant(parent: Node, localName: string): Element | null {
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (!isElement(child)) continue;
    if (localNameOf(child) === localName) return child;
    const found = findDescendant(child, localName);
    if (found) return found;
  }
  return null;
}

export function attr(el: Element, localName: string): string | null {
  const attrs = el.attributes;
  if (!attrs) return null;
  for (let i = 0; i < attrs.length; i++) {
    const a = attrs[i];
    if (!a) continue;
    const name = a.localName || a.name.slice(a.name.indexOf(":") + 1);
    if (name === localName) return a.value;
  }
  return null;
}

export function boolProp(parent: Element | null, localName: string): boolean | undefined {
  if (!parent) return undefined;
  const el = firstChild(parent, localName);
  if (!el) return undefined;
  const val = attr(el, "val");
  if (val === null) return true;
  const lower = val.toLowerCase();
  return lower !== "0" && lower !== "false" && lower !== "off" && lower !== "none";
}
