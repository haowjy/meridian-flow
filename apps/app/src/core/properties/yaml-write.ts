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

export type PropertyPathSegment = string | number;
export type PropertyPath = readonly [string, ...PropertyPathSegment[]];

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
      let container: Node | null = root;
      let valid = true;
      for (let i = 0; i < change.path.length - 1; i += 1) {
        const seg = change.path[i];
        if (typeof seg === "number") {
          if (!isSeq<Node>(container) || seg < 0 || seg >= container.items.length) {
            valid = false;
            break;
          }
          container = container.items[seg] ?? null;
        } else {
          if (!isMap<Node, Node | null>(container)) {
            valid = false;
            break;
          }
          container = pairOf(container, seg)?.value ?? null;
        }
      }
      if (!valid) return null;
      const leaf = change.path[change.path.length - 1];
      if (typeof leaf === "number") {
        if (!isSeq<Node>(container)) return null;
        splice = spliceSeqElement(
          block,
          container,
          leaf,
          change.kind === "set" ? change.value : undefined,
          emit,
        );
      } else {
        if (container !== null && !isMap<Node, Node | null>(container)) return null;
        splice = splicePair(
          block,
          container,
          leaf,
          change.kind === "set" ? change.value : undefined,
          emit,
          trailingNewline && change.path.length === 1,
        );
      }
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
  path: readonly PropertyPathSegment[],
  op: { kind: "set"; value: JsonValue } | { kind: "remove" },
): JsonValue | typeof INVALID_NESTED | typeof UNCHANGED_NESTED {
  const [head, ...tail] = path;
  if (typeof head === "number") {
    if (!Array.isArray(parent) || !Number.isInteger(head) || head < 0) return INVALID_NESTED;
    if (tail.length === 0) {
      if (op.kind === "remove") {
        if (head >= parent.length) return INVALID_NESTED;
        return [...parent.slice(0, head), ...parent.slice(head + 1)];
      }
      if (head > parent.length) return INVALID_NESTED;
      if (head === parent.length) return [...parent, op.value];
      const next = [...parent];
      next[head] = op.value;
      return next;
    }
    if (head >= parent.length) return INVALID_NESTED;
    const nextChild = applyNestedChange(parent[head], tail, op);
    if (nextChild === INVALID_NESTED || nextChild === UNCHANGED_NESTED) return nextChild;
    const next = [...parent];
    next[head] = nextChild;
    return next;
  }

  if (parent != null && (typeof parent !== "object" || Array.isArray(parent))) {
    return INVALID_NESTED;
  }
  if (parent == null && op.kind === "remove") return UNCHANGED_NESTED;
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
    const encoded = emit(value, indent);
    const line = `${" ".repeat(indent)}${emit(key, 0)}:${encoded.startsWith("\n") ? "" : " "}${encoded}`;
    if (map?.range) {
      // Insert after the map's last content line so any inline comment on it stays attached.
      const at = beforeNewline(block, lineEnd(block, Math.max(map.range[0], map.range[1] - 1)));
      const needsLeadingNewline = at > 0 && block[at - 1] !== "\n";
      const needsTrailingNewline = trailingNewline && at === block.length;
      return {
        from: at,
        to: at,
        insert: `${needsLeadingNewline ? "\n" : ""}${line}${needsTrailingNewline ? "\n" : ""}`,
      };
    }
    const at = block.length;
    const needsLeadingNewline = at > 0 && block[at - 1] !== "\n";
    return {
      from: at,
      to: at,
      insert: `${needsLeadingNewline ? "\n" : ""}${line}${trailingNewline ? "\n" : ""}`,
    };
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
    if (block.slice(startOfLine, keyStart).includes("-")) {
      // Compact sequence item (`- key: val`) shares its line with `- `.
      const pairIndex = map?.items.indexOf(pair) ?? -1;
      const nextPair = pairIndex >= 0 ? map?.items[pairIndex + 1] : undefined;
      if (nextPair?.key.range) {
        const between = block.slice(end, nextPair.key.range[0]);
        if (between.includes("#")) {
          const trimFrom =
            keyStart > startOfLine && block[keyStart - 1] === " " ? keyStart - 1 : keyStart;
          return { from: trimFrom, to: end, insert: "\n" };
        }
        return { from: keyStart, to: nextPair.key.range[0], insert: "" };
      }
      return { from: keyStart, to: beforeNewline(block, end), insert: "{}" };
    }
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

function formatBlockSeqItem(encoded: string, indent: number): string {
  const itemPad = " ".repeat(indent + 2);
  return encoded.startsWith(`\n${itemPad}`) ? encoded.slice(1 + itemPad.length) : encoded;
}

function spliceSeqElement(
  block: string,
  sequence: YAMLSeq<Node>,
  index: number,
  value: JsonValue | undefined,
  emit: YamlValueEmitter,
): TextSplice | null {
  const token = sequence.srcToken;
  if (!token || !sequence.range) return null;

  if (value !== undefined && index === sequence.items.length) {
    if (token.type === "flow-collection") {
      return appendFlow(token, emitFlow(value));
    }
    if (token.type === "block-seq") {
      const at = beforeNewline(
        block,
        lineEnd(block, Math.max(sequence.range[0], sequence.range[1] - 1)),
      );
      const body = formatBlockSeqItem(emit(value, token.indent), token.indent);
      return {
        from: at,
        to: at,
        insert: `\n${" ".repeat(token.indent)}- ${body}`,
      };
    }
    return null;
  }

  if (index < 0 || index >= sequence.items.length) return null;
  const item = sequence.items[index];
  const range = item?.range;
  if (!range) return null;

  if (value === undefined) {
    if (token.type === "flow-collection") {
      const cstItem = token.items[index];
      return cstItem ? removeFlow(block, token, cstItem, range[0], range[1]) : null;
    }
    if (token.type === "block-seq") {
      if (sequence.items.length === 1) return null;
      const indicator = token.items[index]?.start.find(({ type }) => type === "seq-item-ind");
      if (!indicator) return null;
      const from = lineStart(block, indicator.offset);
      const to = lineEnd(block, Math.max(range[0], beforeNewline(block, range[1]) - 1));
      if (to === block.length && from > 0 && block[from - 1] === "\n") {
        const prevEnd = block[from - 2] === "\r" ? from - 2 : from - 1;
        return { from: prevEnd, to, insert: "" };
      }
      return { from, to, insert: "" };
    }
    return null;
  }

  if (token.type === "flow-collection") {
    return { from: range[0], to: range[1], insert: emitFlow(value) };
  }
  if (token.type === "block-seq") {
    const end = Math.max(range[0], beforeNewline(block, range[1]));
    const itemCol = range[0] - lineStart(block, range[0]);
    const baseIndent = Math.max(0, itemCol - 2);
    const body = formatBlockSeqItem(emit(value, baseIndent), baseIndent);
    return { from: range[0], to: end, insert: body };
  }
  return null;
}

function spliceSequenceItem(
  block: string,
  sequence: YAMLSeq<Node>,
  values: readonly JsonValue[],
  emit: YamlValueEmitter,
): TextSplice | null {
  const token = sequence.srcToken;
  if (!token || !sequence.range) return null;
  const matches = (index: number, value: JsonValue) => {
    const item = sequence.items[index];
    if (!item) return false;
    if (isScalar(item)) return Object.is(item.value, value);
    return JSON.stringify(item.toJSON()) === JSON.stringify(value);
  };
  const firstChange = values.findIndex((value, index) => !matches(index, value));
  if (values.length === sequence.items.length + 1 && firstChange === sequence.items.length) {
    return spliceSeqElement(block, sequence, firstChange, values[firstChange], emit);
  }
  if (values.length === sequence.items.length && firstChange !== -1) {
    if (values.slice(firstChange + 1).every((value, i) => matches(firstChange + 1 + i, value))) {
      return spliceSeqElement(block, sequence, firstChange, values[firstChange], emit);
    }
    return null;
  }
  if (values.length + 1 !== sequence.items.length) return null;
  const removed = firstChange === -1 ? values.length : firstChange;
  if (!values.slice(removed).every((value, index) => matches(removed + index + 1, value))) {
    return null;
  }
  return spliceSeqElement(block, sequence, removed, undefined, emit);
}
