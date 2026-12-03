import type {
  AgentFields,
  DefinitionRead,
  Diagnostic,
  ModelEntry,
  SkillFields,
} from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { useCallback, useSyncExternalStore } from "react";
import { loadedMars, loadMars } from "@/lib/mars-schema";

export type DefinitionKind = "agent" | "skill";
export type DefinitionPath = `agents/${string}.md` | `skills/${string}/SKILL.md`;
// Mars 0.45 reads bare strings in models verbatim even though its declaration says ModelEntry[].
type AgentDefinitionFields = Omit<AgentFields, "models"> & { models?: (string | ModelEntry)[] };
type DefinitionFields = AgentDefinitionFields | SkillFields;

export type DefinitionReading = DefinitionRead<DefinitionFields> & {
  bodyStart: number | null;
};

export type ReadableDefinitionReading = DefinitionReading & {
  body: string;
  bodyStart: number;
  fields: DefinitionFields;
};

export function definitionPath(kind: DefinitionKind, slug: string): DefinitionPath {
  return kind === "agent" ? `agents/${slug}.md` : `skills/${slug}/SKILL.md`;
}

export function readDefinition(
  mars: Pick<typeof import("@meridian-flow/mars-schema"), "read">,
  path: DefinitionPath,
  text: string,
): DefinitionReading {
  const reading = mars.read(path, text) as DefinitionRead<DefinitionFields>;
  return {
    ...reading,
    bodyStart: reading.body === null ? null : text.length - reading.body.length,
  };
}

// Mars finds the fences; the YAML parser receives only the lines between them.
export function frontmatterBlock(text: string, bodyStart: number) {
  const start = text.indexOf("\n") + 1;
  const end = text.lastIndexOf("\n", bodyStart - (text[bodyStart - 1] === "\n" ? 2 : 1)) + 1;
  return { start, end, block: text.slice(start, end) };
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
    reading !== null &&
    reading.bodyStart !== null &&
    reading.fields !== null &&
    !reading.diagnostics.some(isBlockingDiagnostic)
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

const pending = () => null;

export function useDefinitionReading(
  editor: Editor | null,
  kind: DefinitionKind,
  slug: string,
): DefinitionReading | null {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!editor) return () => {};
      let active = true;
      editor.on("transaction", notify);
      if (!loadedMars()) {
        void loadMars().then(() => {
          if (active) notify();
        });
      }
      return () => {
        active = false;
        editor.off("transaction", notify);
      };
    },
    [editor],
  );
  const snapshot = () => {
    const node = editor?.state.doc.firstChild;
    return node?.type.name === "code_block" ? definitionReading(kind, slug, node) : null;
  };
  return useSyncExternalStore(subscribe, snapshot, pending);
}
