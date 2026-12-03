import {
  type AgentFields,
  type Check,
  check,
  type DefinitionRead,
  type Diagnostic,
  type Dialect,
  type Hint,
  type Inspection,
  inspect,
  type ManifestRead,
  type ModelEntry,
  normalize,
  type Prepared,
  prepare,
  project,
  read,
  resolve,
  rewriteBlock,
  type Selection,
  type SkillFields,
  type SourceInfo,
  selectItems,
  selectVersion,
  version,
} from "@meridian-flow/mars-schema";

export type {
  Answer,
  DependencyEntry,
  LockedDependency,
  Need,
  ResolvedDependency,
} from "@meridian-flow/mars-schema";
export { rewriteBlock };

export const resolveGraph = (input: Omit<Parameters<typeof resolve>[0], "engine">) =>
  resolve({ ...input, engine: { mars: MARS_VERSION } });
export const selectedItems = (input: Parameters<typeof selectItems>[0]) => selectItems(input);

export const MARS_VERSION = version();
export const GRAMMAR_VERSION = `mars-${MARS_VERSION}+flow-17`;

export const selectPackageVersion = (input: Parameters<typeof selectVersion>[0]) =>
  selectVersion(input);

const AGENT_PATH = /^agents\/([^/]+)\.md$/;
const SKILL_PATH = /^skills\/([^/]+)\/SKILL\.md$/;

export const MANIFEST_PATH = "mars.toml";
export const agentPath = (slug: string): `agents/${string}.md` => `agents/${slug}.md`;
export const skillPath = (slug: string): `skills/${string}/SKILL.md` => `skills/${slug}/SKILL.md`;
export const agentSlugOf = (path: string): string | undefined => AGENT_PATH.exec(path)?.[1];
export const skillSlugOf = (path: string): string | undefined => SKILL_PATH.exec(path)?.[1];

export type { AgentFields, Check, Diagnostic, Dialect, Hint, Inspection, Prepared, SkillFields };
export { project as projectRules };

export type AgentModelEntry = Pick<
  ModelEntry,
  "model" | "when" | "effort" | "sandbox" | "no-fallback"
> & {
  match?: "alias" | "id" | "glob";
};

export function modelEntries(fields: AgentFields): AgentModelEntry[] {
  // The WASM reader returns bare names as strings despite the declaration's ModelEntry[].
  const entries = (fields.models ?? (fields.model === null ? [] : [fields.model])).map(
    (value): AgentModelEntry => {
      if (typeof value === "string") return { model: value };
      const { model, effort, sandbox, when, "no-fallback": noFallback } = value;
      return {
        model,
        ...(effort === undefined ? {} : { effort }),
        ...(sandbox === undefined ? {} : { sandbox }),
        ...(when === undefined ? {} : { when }),
        ...(noFallback === undefined ? {} : { "no-fallback": noFallback }),
      };
    },
  );
  // Mars reads the old concrete rules as list entries and keeps glob rules for settings only.
  for (const rule of fields["model-policies"]) {
    const { match, override, when } = rule;
    const entry: AgentModelEntry =
      "alias" in match
        ? { model: match.alias, match: "alias" }
        : "model" in match
          ? { model: match.model, match: "id" }
          : { model: match["model-glob"], match: "glob" };
    entries.push({
      ...entry,
      ...(override?.effort === undefined ? {} : { effort: override.effort }),
      ...(override?.sandbox === undefined ? {} : { sandbox: override.sandbox }),
      ...(when === undefined || entry.match === "glob" ? {} : { when }),
      ...(rule["no-fallback"] ? { "no-fallback": true } : {}),
    });
  }
  return entries;
}

const encoder = new TextEncoder();
const treeOf = (files: Record<string, string>) =>
  new Map(Object.entries(files).map(([path, text]) => [path, encoder.encode(text)]));
export const inspectTree = (tree: Record<string, Uint8Array>, hint?: Hint): Inspection =>
  inspect({ tree: new Map(Object.entries(tree)), ...(hint && { hint }) });

export const normalizeTree = (
  tree: Record<string, Uint8Array>,
  { hint, source, selection }: { hint?: Hint; source?: SourceInfo; selection?: Selection } = {},
) =>
  normalize({
    tree: new Map(Object.entries(tree)),
    ...(hint && { hint }),
    ...(source && { source }),
    ...(selection && { selection }),
  });

export const readPackage = (files: Record<string, string>): Prepared =>
  prepare({ files: treeOf(files), context: "package" });
export const checkFiles = (files: Record<string, string>, unreadable: string[]): Check => {
  const verdict = check({
    files: treeOf({ ...files, ...Object.fromEntries(unreadable.map((path) => [path, ""])) }),
    context: "package",
    dependencies: {},
  });
  for (const path of unreadable) delete verdict.diagnostics[path];
  const names = unreadable.map((path) => `\`${path}\``);
  for (const [path, found] of Object.entries(verdict.diagnostics)) {
    verdict.diagnostics[path] = found.filter(
      (item) =>
        item.code !== "definition.duplicate-name" ||
        !names.some((name) => item.message.includes(name)),
    );
  }
  return verdict;
};

export const readManifest = (text: string): ManifestRead => read(MANIFEST_PATH, text);
export const readSkill = (slug: string, text: string): DefinitionRead<SkillFields> =>
  read(skillPath(slug), text);

export const bodyOf = (reading: { body: string | null }): string =>
  (reading.body ?? "").replace(/^\r?\n/, "");
