import type { JsonValue } from "@meridian-flow/mars-schema";
import { isMap, isScalar, isSeq, type Node, parseDocument, type YAMLMap } from "yaml";
import {
  type DefinitionPath,
  type DefinitionReading,
  isReadableReading,
  readDefinition,
} from "./definition-reading";
import { type TextSplice, textSplice } from "./text-splice";

export { applyTextSplice } from "./text-splice";

export type FieldChange = {
  path: readonly [string] | readonly [string, string];
  value: JsonValue | undefined;
};

type Mars = Pick<typeof import("@meridian-flow/mars-schema"), "read" | "emitValue">;

export function fieldWrite(
  path: DefinitionPath,
  text: string,
  changes: readonly FieldChange[],
  mars: Mars,
  before: DefinitionReading = readDefinition(mars, path, text),
): TextSplice[] | null {
  if (!isReadableReading(before)) return null;
  const wanted = new Map(before.frontmatter);
  for (const {
    path: [key, child],
    value,
  } of changes) {
    if (child === undefined) set(wanted, key, value);
    else {
      const parent = wanted.get(key);
      if (parent != null && (typeof parent !== "object" || Array.isArray(parent))) return null;
      if (parent == null && value === undefined) continue;
      const entries = new Map(Object.entries(parent ?? {}));
      set(entries, child, value);
      wanted.set(key, Object.fromEntries(entries));
    }
  }
  const expected = JSON.stringify([...wanted]);
  if (expected === JSON.stringify(before.frontmatter)) return [];

  // Mars has already found both fences. Drop the first and last lines of its prefix.
  const frontmatter = text.slice(0, before.bodyStart);
  const start = frontmatter.indexOf("\n") + 1;
  const end =
    frontmatter.lastIndexOf(
      "\n",
      frontmatter.endsWith("\n") ? frontmatter.length - 2 : frontmatter.length - 1,
    ) + 1;
  const block = frontmatter.slice(start, end);
  const doc = parseDocument(block, { keepSourceTokens: true });
  if (doc.errors.length !== 0 || (doc.contents && (!isMap(doc.contents) || doc.contents.flow))) {
    return null;
  }
  const root: YAMLMap<Node, Node | null> | null = doc.contents;

  const plan = (edits: readonly FieldChange[]) => {
    const replacements: TextSplice[] = [];
    for (const {
      path: [key, child],
      value,
    } of [...edits].reverse()) {
      let map = root;
      let field = key;
      if (child !== undefined) {
        const node = pairOf(root, key)?.value;
        if (!isMap<Node, Node | null>(node) || node.flow) return null;
        map = node;
        field = child;
      }
      const splice = splicePair(block, map, field, value, mars.emitValue);
      if (splice) {
        const trimmed = textSplice(block.slice(splice.from, splice.to), splice.insert);
        if (trimmed.from === trimmed.to && trimmed.insert === "") continue;
        replacements.push({
          from: start + splice.from + trimmed.from,
          to: start + splice.from + trimmed.to,
          insert: trimmed.insert,
        });
      }
    }

    replacements.sort((a, b) => b.from - a.from || b.to - a.to);
    let next = text;
    let limit = end;
    for (const { from, to, insert } of replacements) {
      if (to > limit) return null;
      next = next.slice(0, from) + insert + next.slice(to);
      limit = from;
    }
    const after = readDefinition(mars, path, next);
    return isReadableReading(after) &&
      after.body === before.body &&
      JSON.stringify(after.frontmatter) === expected
      ? replacements
      : null;
  };

  try {
    return (
      plan(changes) ??
      plan(
        [...new Set(changes.map(({ path: [key] }) => key))].map<FieldChange>((key) => ({
          path: [key],
          value: wanted.get(key),
        })),
      )
    );
  } catch (error) {
    // Mars rejects values it cannot round-trip, such as integers outside JSON's safe range.
    const code = (error as { code?: string }).code;
    if (code?.startsWith("edit.") || code?.startsWith("input.")) return null;
    throw error;
  }
}

function set(map: Map<string, JsonValue>, key: string, value: JsonValue | undefined) {
  if (value === undefined) map.delete(key);
  else map.set(key, value);
}

function pairOf(map: YAMLMap<Node, Node | null> | null, key: string) {
  return map?.items.find((pair) => isScalar(pair.key) && pair.key.value === key);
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

function splicePair(
  block: string,
  map: YAMLMap<Node, Node | null> | null,
  key: string,
  value: JsonValue | undefined,
  emit: Mars["emitValue"],
): TextSplice | null {
  const pair = pairOf(map, key);
  const indent = map?.srcToken?.type === "block-map" ? map.srcToken.indent : 0;
  if (!pair) {
    if (value === undefined) return null;
    const at = map?.range?.[1] ?? block.length;
    const encoded = emit(value, indent);
    const insert = `${" ".repeat(indent)}${emit(key, 0)}:${encoded.startsWith("\n") ? "" : " "}${encoded}\n`;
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
    const end = lineEnd(block, Math.max(at, valueEnd - 1));
    return { from: lineStart(block, keyStart), to: end, insert: "" };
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
