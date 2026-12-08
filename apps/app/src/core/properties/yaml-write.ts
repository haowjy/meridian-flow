import type { JsonValue } from "@meridian/contracts/threads";
import { readFrontmatter } from "@meridian/markup/frontmatter";
import YAML, { isMap, isScalar, isSeq, type Node, parseDocument, type YAMLMap } from "yaml";
import { type TextSplice, textSplice } from "./text-splice";

export type PropertyPath = readonly [string] | readonly [string, string];

export type PropertyChange =
  | { kind: "set"; path: PropertyPath; value: JsonValue }
  | { kind: "remove"; path: PropertyPath }
  | { kind: "rename"; from: string; to: string };

export type YamlValueEmitter = (value: JsonValue, indent: number) => string;

const YAML_OPTIONS = { version: "1.2", schema: "core", lineWidth: 0, indent: 2 } as const;

export function emitYamlValue(value: JsonValue, indent: number): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new RangeError("Non-finite number");
    return String(value);
  }
  if (typeof value === "string") {
    if (value.includes("\n") || value.includes("\r")) {
      const scalar = new YAML.Scalar(value);
      scalar.type = YAML.Scalar.QUOTE_DOUBLE;
      return YAML.stringify(scalar, YAML_OPTIONS).trimEnd();
    }
    return YAML.stringify(value, YAML_OPTIONS).trimEnd();
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const pad = " ".repeat(indent + 2);
    const lines = YAML.stringify(value, YAML_OPTIONS).trimEnd().split("\n");
    return `\n${lines.map((line) => `${pad}${line}`).join("\n")}`;
  }
  const keys = Object.keys(value);
  if (keys.length === 0) return "{}";
  const pad = " ".repeat(indent + 2);
  const lines = YAML.stringify(value, YAML_OPTIONS).trimEnd().split("\n");
  return `\n${lines.map((line) => `${pad}${line}`).join("\n")}`;
}

export function spliceYamlBlock(
  block: string,
  changes: readonly PropertyChange[],
  emit: YamlValueEmitter,
  { trailingNewline = true }: { trailingNewline?: boolean } = {},
): TextSplice[] | null {
  const doc = parseDocument(block, { keepSourceTokens: true });
  if (doc.errors.length !== 0 || (doc.contents && (!isMap(doc.contents) || doc.contents.flow))) {
    return null;
  }
  const root: YAMLMap<Node, Node | null> | null = doc.contents;
  const replacements: TextSplice[] = [];

  for (const change of [...changes].reverse()) {
    let splice: TextSplice | null = null;
    if (change.kind === "rename") {
      splice = spliceRename(root, change.from, change.to, emit);
    } else {
      const [key, child] = change.path;
      let map = root;
      let field = key;
      if (child !== undefined) {
        const node = pairOf(root, key)?.value;
        if (!isMap<Node, Node | null>(node) || node.flow) return null;
        map = node;
        field = child;
      }
      splice = splicePair(
        block,
        map,
        field,
        change.kind === "set" ? change.value : undefined,
        emit,
        trailingNewline,
      );
    }
    if (splice) {
      const trimmed = textSplice(block.slice(splice.from, splice.to), splice.insert);
      if (trimmed.from === trimmed.to && trimmed.insert === "") continue;
      replacements.push({
        from: splice.from + trimmed.from,
        to: splice.from + trimmed.to,
        insert: trimmed.insert,
      });
    }
  }

  replacements.sort((a, b) => b.from - a.from || b.to - a.to);
  let limit = block.length;
  for (const { from, to } of replacements) {
    if (to > limit) return null;
    limit = from;
  }
  return replacements;
}

export function applySplices(text: string, splices: readonly TextSplice[]): string {
  let next = text;
  for (const { from, to, insert } of splices) {
    next = next.slice(0, from) + insert + next.slice(to);
  }
  return next;
}

export function writeFrontmatterProperties(
  yamlText: string,
  changes: readonly PropertyChange[],
): TextSplice[] | null {
  const before = readFrontmatter(yamlText);
  if (!before.readable) return null;

  const wanted = new Map<string, JsonValue>(
    before.entries.map((entry) => [entry.key, entry.value]),
  );
  const orderedKeys = before.entries.map((entry) => entry.key);

  for (const change of changes) {
    if (change.kind === "rename") {
      if (change.from === change.to) continue;
      if (!wanted.has(change.from) || wanted.has(change.to)) return null;
      const value = wanted.get(change.from) as JsonValue;
      const idx = orderedKeys.indexOf(change.from);
      if (idx === -1) return null;
      orderedKeys[idx] = change.to;
      wanted.delete(change.from);
      wanted.set(change.to, value);
    } else if (change.path.length === 1) {
      const [key] = change.path;
      if (change.kind === "remove") {
        if (wanted.delete(key)) {
          const idx = orderedKeys.indexOf(key);
          if (idx !== -1) orderedKeys.splice(idx, 1);
        }
      } else {
        if (!wanted.has(key)) orderedKeys.push(key);
        wanted.set(key, change.value);
      }
    } else {
      const [key, child] = change.path;
      const parent = wanted.get(key);
      if (parent != null && (typeof parent !== "object" || Array.isArray(parent))) return null;
      if (parent == null && change.kind === "remove") continue;
      const entries = new Map(Object.entries(parent ?? {}));
      if (change.kind === "remove") entries.delete(child);
      else entries.set(child, change.value);
      if (!wanted.has(key)) orderedKeys.push(key);
      wanted.set(key, Object.fromEntries(entries));
    }
  }

  const expectedEntries = orderedKeys.map((key) => [key, wanted.get(key)] as const);
  const beforeEntries = before.entries.map((entry) => [entry.key, entry.value] as const);
  if (JSON.stringify(expectedEntries) === JSON.stringify(beforeEntries)) return [];

  try {
    const replacements = spliceYamlBlock(yamlText, changes, emitYamlValue, {
      trailingNewline: false,
    });
    if (!replacements) return null;
    const next = applySplices(yamlText, replacements);
    const after = readFrontmatter(next);
    if (!after.readable) return null;
    const afterEntries = after.entries.map((entry) => [entry.key, entry.value] as const);
    return JSON.stringify(afterEntries) === JSON.stringify(expectedEntries) ? replacements : null;
  } catch {
    return null;
  }
}

function pairOf(map: YAMLMap<Node, Node | null> | null, key: string) {
  return map?.items.find((pair) => isScalar(pair.key) && String(pair.key.value) === key);
}

function lineStart(text: string, at: number) {
  return at > 0 ? text.lastIndexOf("\n", at - 1) + 1 : 0;
}

function lineEnd(text: string, at: number) {
  const next = text.indexOf("\n", at);
  return next === -1 ? text.length : next + 1;
}

function beforeNewline(text: string, end: number) {
  if (text[end - 1] === "\n") end--;
  if (text[end - 1] === "\r") end--;
  return end;
}

function spliceRename(
  map: YAMLMap<Node, Node | null> | null,
  fromKey: string,
  toKey: string,
  emit: YamlValueEmitter,
): TextSplice | null {
  const pair = pairOf(map, fromKey);
  if (!pair?.key.range) return null;
  const [keyStart, keyEnd] = pair.key.range;
  return { from: keyStart, to: keyEnd, insert: emit(toKey, 0) };
}

function splicePair(
  block: string,
  map: YAMLMap<Node, Node | null> | null,
  key: string,
  value: JsonValue | undefined,
  emit: YamlValueEmitter,
  trailingNewline: boolean,
): TextSplice | null {
  const pair = pairOf(map, key);
  const indent = map?.srcToken?.type === "block-map" ? map.srcToken.indent : 0;
  if (!pair) {
    if (value === undefined) return null;
    const at = map?.range?.[1] ?? block.length;
    const encoded = emit(value, indent);
    const needsLeadingNewline = at > 0 && block[at - 1] !== "\n";
    const line = `${" ".repeat(indent)}${emit(key, 0)}:${encoded.startsWith("\n") ? "" : " "}${encoded}`;
    const insert = trailingNewline
      ? `${needsLeadingNewline ? "\n" : ""}${line}\n`
      : `${needsLeadingNewline ? "\n" : ""}${line}${at < block.length && block[at] !== "\n" ? "\n" : ""}`;
    return { from: at, to: at, insert };
  }

  const keyStart = pair.key.range?.[0];
  const colon = pair.srcToken?.sep?.find(({ type }) => type === "map-value-ind");
  if (keyStart === undefined || !colon) return null;
  const at = colon.offset + 1;
  const node = pair.value;
  const range = node?.srcToken ? node.range : undefined;
  const [start, valueEnd] = range ?? [at, at];
  if (value === undefined) {
    const startOfLine = lineStart(block, keyStart);
    const end = lineEnd(block, Math.max(at, valueEnd - 1));
    if (
      !trailingNewline &&
      end === block.length &&
      startOfLine > 0 &&
      block[startOfLine - 1] === "\n"
    ) {
      const prevEnd = block[startOfLine - 2] === "\r" ? startOfLine - 2 : startOfLine - 1;
      return { from: prevEnd, to: end, insert: "" };
    }
    return { from: startOfLine, to: end, insert: "" };
  }

  const end = Math.max(start, beforeNewline(block, valueEnd));
  const leading = block.slice(at, start);
  const followingLine = lineStart(block, start) !== lineStart(block, at);
  const encoded =
    isSeq(node) &&
    node.flow &&
    !block.slice(start, end).includes("\n") &&
    Array.isArray(value) &&
    value.every((item) => typeof item === "string")
      ? `[${value.map((item) => emit(item, 0)).join(", ")}]`
      : emit(value, indent);

  const token = node?.srcToken;
  const header = token?.type === "block-scalar" ? token.props[0] : undefined;
  const headerTail =
    header?.type === "block-scalar-header"
      ? block.slice(
          header.offset + header.source.length,
          beforeNewline(block, lineEnd(block, start)),
        )
      : "";
  if (!encoded.startsWith("\n")) {
    if (range && (!followingLine || start - lineStart(block, start) > indent)) {
      return { from: start, to: end, insert: encoded + headerTail };
    }
    // An indentless list can sit under its key, but a scalar can't.
    return { from: at, to: end, insert: ` ${encoded}${leading.trimEnd()}${headerTail}` };
  }

  if (followingLine) {
    const lead = block.slice(at, beforeNewline(block, lineStart(block, start)));
    return { from: at, to: end, insert: lead + encoded + headerTail };
  }
  const lineTail = beforeNewline(block, lineEnd(block, end));
  const trailing = block.slice(end, lineTail);
  return { from: at, to: lineTail, insert: trailing + headerTail + encoded };
}
