import { serializeFrontmatter } from "@meridian/markup/frontmatter";
import type {
  AgentFields,
  DefinitionRead,
  Diagnostic,
  ModelEntry,
  SkillFields,
} from "@meridian-flow/mars-schema";
import type { Node } from "@tiptap/pm/model";
import { loadedMars } from "@/lib/mars-schema";

export type DefinitionKind = "agent" | "skill";
export type DefinitionPath = `agents/${string}.md` | `skills/${string}/SKILL.md`;
// Mars 0.45 reads bare strings in models verbatim even though its declaration says ModelEntry[].
type AgentDefinitionFields = Omit<AgentFields, "models"> & { models?: (string | ModelEntry)[] };
type DefinitionFields = AgentDefinitionFields | SkillFields;

export type DefinitionReading = DefinitionRead<DefinitionFields>;
export type ReadableDefinitionReading = DefinitionReading & { fields: DefinitionFields };

export function definitionPath(kind: DefinitionKind, slug: string): DefinitionPath {
  return kind === "agent" ? `agents/${slug}.md` : `skills/${slug}/SKILL.md`;
}

export function readDefinition(
  mars: Pick<typeof import("@meridian-flow/mars-schema"), "read">,
  path: DefinitionPath,
  text: string,
): DefinitionReading {
  return mars.read(path, serializeFrontmatter(text)) as DefinitionReading;
}

const unreadable = new Set([
  "frontmatter.missing",
  "frontmatter.unclosed",
  "frontmatter.too-large",
  "frontmatter.too-deep",
]);

export function isBlockingDiagnostic({ code, severity }: Diagnostic): boolean {
  return severity === "error" && (code.startsWith("yaml.") || unreadable.has(code));
}

export function isReadableReading(
  reading: DefinitionReading | null,
): reading is ReadableDefinitionReading {
  return (
    reading !== null && reading.fields !== null && !reading.diagnostics.some(isBlockingDiagnostic)
  );
}

const readings = new WeakMap<Node, { path: DefinitionPath; reading: DefinitionReading }>();

export function definitionReading(
  kind: DefinitionKind,
  slug: string,
  node: Node,
): DefinitionReading | null {
  const mars = loadedMars();
  if (!mars) return null;
  const path = definitionPath(kind, slug);
  const cached = readings.get(node);
  if (cached?.path === path) return cached.reading;
  const reading = readDefinition(mars, path, node.textContent);
  readings.set(node, { path, reading });
  return reading;
}
