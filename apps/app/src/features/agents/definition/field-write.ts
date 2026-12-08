import type { JsonValue } from "@meridian-flow/mars-schema";
import { applyTextSplice, type TextSplice } from "@/core/properties/text-splice";
import { applySplices, type PropertyChange, spliceYamlBlock } from "@/core/properties/yaml-write";
import {
  type DefinitionPath,
  type DefinitionReading,
  frontmatterBlock,
  isReadableReading,
  readDefinition,
} from "./definition-reading";

export { applyTextSplice };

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

  const { start, block } = frontmatterBlock(text, before.bodyStart);

  const plan = (edits: readonly FieldChange[]) => {
    const propertyChanges: PropertyChange[] = edits.map((edit) =>
      edit.value === undefined
        ? { kind: "remove", path: edit.path }
        : { kind: "set", path: edit.path, value: edit.value },
    );
    const localSplices = spliceYamlBlock(block, propertyChanges, mars.emitValue, {
      trailingNewline: true,
    });
    if (!localSplices) return null;
    const replacements: TextSplice[] = localSplices.map(({ from, to, insert }) => ({
      from: start + from,
      to: start + to,
      insert,
    }));
    const next = applySplices(text, replacements);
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
