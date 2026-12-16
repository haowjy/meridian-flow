import type { JsonValue } from "@meridian/contracts/threads";
import { readFrontmatter } from "@meridian/markup/frontmatter";
import YAML, {
  type CST,
  isMap,
  isScalar,
  isSeq,
  type Node,
  parseDocument,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import { type TextSplice, textSplice } from "./text-splice";

export type PropertyPath = readonly [string, ...string[]];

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

/** One property as the YAML line(s) a writer copies and pastes between notes. */
export function propertyAsYaml(key: string, value: JsonValue): string {
  return YAML.stringify({ [key]: value }, YAML_OPTIONS).trimEnd();
}

export function spliceYamlBlock(
  block: string,
  changes: readonly PropertyChange[],
  emit: YamlValueEmitter,
  { trailingNewline = true }: { trailingNewline?: boolean } = {},
): TextSplice[] | null {
  const doc = parseDocument(block, { version: "1.2", schema: "core", keepSourceTokens: true });
  if (doc.errors.length !== 0 || (doc.contents && !isMap(doc.contents))) {
    return null;
  }
  const root: YAMLMap<Node, Node | null> | null = doc.contents;
  const replacements: TextSplice[] = [];
  const crlf = /\r?\n/.exec(block)?.[0] === "\r\n";

  for (const change of [...changes].reverse()) {
    let splice: TextSplice | null = null;
    if (change.kind === "rename") {
      splice = spliceRename(root, change.from, change.to, emit);
    } else {
      let map: YAMLMap<Node, Node | null> | null = root;
      for (let i = 0; i < change.path.length - 1; i += 1) {
        const node = pairOf(map, change.path[i])?.value;
        if (!isMap<Node, Node | null>(node)) return null;
        map = node;
      }
      const field = change.path[change.path.length - 1];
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
      const insert = crlf ? splice.insert.replace(/(?<!\r)\n/g, "\r\n") : splice.insert;
      const trimmed = textSplice(block.slice(splice.from, splice.to), insert);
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

export function applyPropertyChanges(
  entries: readonly (readonly [string, JsonValue])[],
  changes: readonly PropertyChange[],
): Map<string, JsonValue> | null {
  let wanted = new Map<string, JsonValue>(entries);

  for (const change of changes) {
    if (change.kind === "rename") {
      if (change.from === change.to) continue;
      if (!wanted.has(change.from) || wanted.has(change.to)) return null;
      const rebuilt = new Map<string, JsonValue>();
      for (const [k, v] of wanted) {
        rebuilt.set(k === change.from ? change.to : k, v);
      }
      wanted = rebuilt;
    } else if (change.path.length === 1) {
      const [key] = change.path;
      if (change.kind === "remove") wanted.delete(key);
      else wanted.set(key, change.value);
    } else {
      const [key, ...rest] = change.path;
      const updated = applyNestedChange(
        wanted.get(key),
        rest,
        change.kind === "set" ? { kind: "set", value: change.value } : { kind: "remove" },
      );
      if (updated === INVALID_NESTED) return null;
      if (updated !== UNCHANGED_NESTED) wanted.set(key, updated);
    }
  }

  return wanted;
}

const INVALID_NESTED = Symbol("invalid-nested");
const UNCHANGED_NESTED = Symbol("unchanged-nested");

function applyNestedChange(
  parent: JsonValue | undefined,
  path: readonly string[],
  op: { kind: "set"; value: JsonValue } | { kind: "remove" },
): JsonValue | typeof INVALID_NESTED | typeof UNCHANGED_NESTED {
  if (parent != null && (typeof parent !== "object" || Array.isArray(parent))) {
    return INVALID_NESTED;
  }
  if (parent == null && op.kind === "remove") return UNCHANGED_NESTED;
  const [head, ...tail] = path;
  const entries = new Map<string, JsonValue>(Object.entries(parent ?? {}));
  if (tail.length === 0) {
    if (op.kind === "remove") entries.delete(head);
    else entries.set(head, op.value);
    return Object.fromEntries(entries);
  }
  const nextChild = applyNestedChange(entries.get(head), tail, op);
  if (nextChild === INVALID_NESTED || nextChild === UNCHANGED_NESTED) return nextChild;
  entries.set(head, nextChild);
  return Object.fromEntries(entries);
}

export function writeFrontmatterProperties(
  yamlText: string,
  changes: readonly PropertyChange[],
): TextSplice[] | null {
  const before = readFrontmatter(yamlText);
  if (!before.readable) return null;

  const beforeEntries = before.entries.map((entry) => [entry.key, entry.value] as const);
  const wanted = applyPropertyChanges(beforeEntries, changes);
  if (!wanted) return null;

  const expectedEntries = [...wanted];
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
  return { from: keyStart, to: keyEnd, insert: map?.flow ? emitFlow(toKey) : emit(toKey, 0) };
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
  const flow = map?.srcToken?.type === "flow-collection" ? map.srcToken : undefined;
  if (!pair) {
    if (value !== undefined && flow) {
      return appendFlow(flow, `${emitFlow(key)}: ${emitFlow(value)}`);
    }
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
  if (keyStart === undefined) return null;
  const at = colon ? colon.offset + 1 : (pair.key.range?.[1] ?? keyStart);
  const node = pair.value;
  const range = node?.srcToken ? node.range : undefined;
  const [start, valueEnd] = range ?? [at, at];
  if (value === undefined) {
    if (flow && pair.srcToken) {
      const explicitKey = pair.srcToken.start.find(({ type }) => type === "explicit-key-ind");
      return removeFlow(block, flow, pair.srcToken, explicitKey?.offset ?? keyStart, valueEnd);
    }
    if (!colon) return null;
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

  if (isSeq<Node>(node) && Array.isArray(value)) {
    const itemSplice = spliceSequenceItem(block, node, value, emit);
    if (itemSplice) return itemSplice;
  }
  const end = Math.max(start, beforeNewline(block, valueEnd));
  if (flow) {
    const encoded = emitFlow(value);
    return { from: start, to: end, insert: range ? encoded : `${colon ? "" : ":"} ${encoded}` };
  }
  if (!colon) return null;
  const leading = block.slice(at, start);
  const followingLine = lineStart(block, start) !== lineStart(block, at);
  const encoded =
    isSeq(node) && node.flow && Array.isArray(value) ? emitFlow(value) : emit(value, indent);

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

function emitFlow(value: JsonValue) {
  if (typeof value === "string" && /[\r\n]/.test(value)) return emitYamlValue(value, 0);
  // A value encoded on its own does not quote flow punctuation (e.g. the comma in a tag).
  return YAML.stringify([value], {
    ...YAML_OPTIONS,
    collectionStyle: "flow",
    flowCollectionPadding: false,
  })
    .trimEnd()
    .slice(1, -1);
}

function appendFlow(flow: CST.FlowCollection, value: string): TextSplice {
  const at = flow.end[0].offset;
  const last = flow.items.at(-1);
  const prefix =
    last?.key || last?.value
      ? ", "
      : last?.start.some((token) => token.type === "comma")
        ? " "
        : "";
  return { from: at, to: at, insert: prefix + value };
}

function removeFlow(
  block: string,
  flow: CST.FlowCollection,
  item: CST.CollectionItem,
  from: number,
  to: number,
): TextSplice {
  const priorComma = item.start.find(({ type }) => type === "comma");
  const nextComma = flow.items[flow.items.indexOf(item) + 1]?.start.find(
    ({ type }) => type === "comma",
  );
  if (priorComma) {
    // Keep the intervening trivia if it holds a comment on the previous item.
    const lead = block.slice(priorComma.offset + 1, from);
    return {
      from: priorComma.offset,
      to,
      insert: lead.includes("#") ? lead : "",
    };
  }
  if (nextComma) {
    return { from, to: nextComma.offset + 1, insert: block.slice(to, nextComma.offset) };
  }
  return { from, to, insert: "" };
}

function spliceSequenceItem(
  block: string,
  sequence: YAMLSeq<Node>,
  values: readonly JsonValue[],
  emit: YamlValueEmitter,
): TextSplice | null {
  const token = sequence.srcToken;
  if (!token || !sequence.range) return null;
  // Arrays in the form are edited one chip at a time. Keep every retained item's source.
  const matches = (index: number, value: JsonValue) => {
    const item = sequence.items[index];
    return isScalar(item) && Object.is(item.value, value);
  };
  const firstChange = values.findIndex((value, index) => !matches(index, value));
  if (values.length === sequence.items.length + 1 && firstChange === sequence.items.length) {
    const value = values[firstChange];
    if (token.type === "flow-collection") return appendFlow(token, emitFlow(value));
    if (token.type === "block-seq" && (value === null || typeof value !== "object")) {
      const end = sequence.range[1];
      const at = beforeNewline(block, end);
      return {
        from: at,
        to: at,
        insert: `\n${" ".repeat(token.indent)}- ${emit(value, token.indent)}`,
      };
    }
  }
  if (values.length + 1 !== sequence.items.length) return null;
  const removed = firstChange === -1 ? values.length : firstChange;
  if (!values.slice(removed).every((value, index) => matches(removed + index + 1, value))) {
    return null;
  }
  const range = sequence.items[removed]?.range;
  if (!range) return null;
  if (token.type === "flow-collection") {
    const item = token.items[removed];
    return item ? removeFlow(block, token, item, range[0], range[1]) : null;
  }
  if (token.type === "block-seq" && values.length > 0) {
    const indicator = token.items[removed]?.start.find(({ type }) => type === "seq-item-ind");
    if (indicator) return { from: lineStart(block, indicator.offset), to: range[2], insert: "" };
  }
  return null;
}
