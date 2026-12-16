import { applyTextSplice, type TextSplice } from "@/core/properties/text-splice";
import {
  applyPropertyChanges,
  applySplices,
  type PropertyChange,
  spliceYamlBlock,
} from "@/core/properties/yaml-write";
import {
  type DefinitionPath,
  type DefinitionReading,
  isReadableReading,
  readDefinition,
} from "./definition-reading";

export { applyTextSplice };

type Mars = Pick<typeof import("@meridian-flow/mars-schema"), "read" | "emitValue">;

export function fieldWrite(
  path: DefinitionPath,
  text: string,
  changes: readonly PropertyChange[],
  mars: Mars,
  before: DefinitionReading = readDefinition(mars, path, text),
): TextSplice[] | null {
  if (!isReadableReading(before)) return null;
  const wanted = applyPropertyChanges(before.frontmatter, changes);
  if (!wanted) return null;
  const expected = JSON.stringify([...wanted]);
  if (expected === JSON.stringify(before.frontmatter)) return [];

  const plan = (edits: readonly PropertyChange[]) => {
    const replacements = spliceYamlBlock(text, edits, mars.emitValue, { trailingNewline: false });
    if (!replacements) return null;
    const next = applySplices(text, replacements);
    const after = readDefinition(mars, path, next);
    return isReadableReading(after) &&
      after.body === before.body &&
      JSON.stringify(after.frontmatter) === expected
      ? replacements
      : null;
  };

  try {
    const fallbackKeys = [
      ...new Set(
        changes.flatMap((change) =>
          change.kind === "rename" ? [change.from, change.to] : [change.path[0]],
        ),
      ),
    ];
    return (
      plan(changes) ??
      plan(
        fallbackKeys.map<PropertyChange>((key) => {
          const value = wanted.get(key);
          return value === undefined
            ? { kind: "remove", path: [key] }
            : { kind: "set", path: [key], value };
        }),
      )
    );
  } catch (error) {
    // Mars rejects values it cannot round-trip, such as integers outside JSON's safe range.
    const code = (error as { code?: string }).code;
    if (code?.startsWith("edit.") || code?.startsWith("input.")) return null;
    throw error;
  }
}
