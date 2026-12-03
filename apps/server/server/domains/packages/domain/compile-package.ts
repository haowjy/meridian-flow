import type { AgentFinding, ReasoningLevel } from "@meridian/contracts/agents";
import { canonicalizeJsonObject } from "../../../shared/canonical-json.js";
import { sha256 } from "./helpers.js";
import {
  IMPORT_RECORD_PATH,
  type ImportRecord,
  readPackageImport,
} from "./import/import-record.js";
import {
  type AgentFields,
  type AgentModelEntry,
  agentSlugOf,
  bodyOf,
  type Check,
  checkFiles,
  type Diagnostic,
  GRAMMAR_VERSION,
  MANIFEST_PATH,
  modelEntries,
  type Prepared,
  readPackage,
  skillSlugOf,
} from "./mars.js";
import { projectTools, type ToolMetadata } from "./tool-rules.js";
import type { SkillFiles } from "./types.js";

export class AgentSourceError extends Error {}

export interface AgentSourceSnapshot {
  coordinate: string;
  files: SkillFiles;
  problems?: Record<string, string>;
}

export type PackageDiagnostic = AgentFinding;

export interface NormalizedAgentMetadata {
  name?: string;
  description?: string;
  effort?: ReasoningLevel;
  models?: AgentModelEntry[];
  mode?: "primary" | "subagent";
  sandbox?: NonNullable<AgentFields["sandbox"]>;
  "model-invocable"?: boolean;
  "user-invocable"?: boolean;
  tools?: string[];
  "disallowed-tools"?: string[];
  subagents?: string[];
  skills?: { load?: string[]; available?: string[] };
}
export interface CompiledAgentDefinition {
  schemaVersion: 1;
  systemPrompt: string;
  metadata: NormalizedAgentMetadata;
}

export interface CompiledAgent {
  slug: string;
  name: string;
  description: string;
  diagnostics: PackageDiagnostic[];
  definition: CompiledAgentDefinition | null;
}
export interface CompiledPackage {
  coordinate: string;
  grammarVersion: string;
  contentDigest: string;
  files: SkillFiles;
  problems: Record<string, string>;
  agents: CompiledAgent[];
  skills: Array<{ slug: string; diagnostics: PackageDiagnostic[] }>;
  findings: PackageDiagnostic[];
  dependencies: Array<{ name: string; url?: string }>;
  importRecord?: ImportRecord;
}

export const isError = (item: { severity: string }): boolean => item.severity === "error";

export function compilePackage(
  input: AgentSourceSnapshot,
  grammarVersion: string = GRAMMAR_VERSION,
): CompiledPackage {
  const files = validatedFiles(input);
  const problems = input.problems ?? {};
  const prepared = readPackage(files);
  const verdict = checkFiles(files, Object.keys(problems));
  const manifest = compileManifest(verdict, files, problems);
  const { record: importRecord, finding: importFinding } = readPackageImport(files);
  const unresolved = importRecord?.taken.unresolved;
  const packageErrors = manifest.filter(isError);
  const skills = readSkills(prepared, verdict, problems, packageErrors);

  const drafts = new Map<string, Draft>();
  for (const path of [...Object.keys(files), ...Object.keys(problems)].sort()) {
    const slug = agentSlugOf(path);
    if (slug === undefined) continue;
    drafts.set(
      slug,
      Object.hasOwn(problems, path)
        ? problemAgent(slug, path, [
            ...packageErrors,
            flow(path, "file-unreadable", problems[path]),
          ])
        : draftAgent(slug, path, prepared, verdict, packageErrors),
    );
  }

  const agents = [...drafts.values()].map((draft) => {
    const definition = draft.errors.length === 0 ? definitionOf(draft) : null;
    return {
      slug: draft.slug,
      name: draft.fields?.name ?? draft.slug,
      description: draft.fields?.description ?? "",
      diagnostics: [...draft.errors, ...draft.warnings],
      definition,
    };
  });
  return {
    coordinate: input.coordinate,
    grammarVersion,
    contentDigest: sourceDigest(input),
    files,
    problems,
    skills: [...skills].map(([slug, diagnostics]) => ({ slug, diagnostics })),
    agents,
    dependencies: verdict.missing_dependencies.map(({ name }) => ({
      name,
      url: prepared.manifest?.reading.dependencies?.[name]?.url,
    })),
    importRecord,
    findings: distinct([
      ...manifest,
      ...(importFinding ? [importFinding] : []),
      ...(unresolved
        ? [
            flow(IMPORT_RECORD_PATH, "dependency-unresolved", unresolved, "warning", [
              "taken",
              "unresolved",
            ]),
          ]
        : []),
      ...agents.flatMap((agent) => agent.diagnostics),
      ...[...skills.values()].flat(),
      ...Object.keys(verdict.diagnostics).flatMap((file) => foundIn(verdict, file)),
    ]),
  };
}

function distinct(items: PackageDiagnostic[]): PackageDiagnostic[] {
  const seen = new Map<string, PackageDiagnostic>();
  for (const item of items) {
    seen.set(JSON.stringify([item.file, item.code, item.path, item.message]), item);
  }
  return [...seen.values()];
}

export function sourceDigest(input: AgentSourceSnapshot): string {
  const problems = input.problems ?? {};
  return sha256(
    JSON.stringify(
      canonicalizeJsonObject({
        kind: "meridian.agent-source",
        coordinate: input.coordinate,
        files: input.files,
        ...(Object.keys(problems).length ? { problems } : {}),
      }),
    ),
  );
}

export function isPackagePath(name: string): boolean {
  return !(
    name.startsWith("/") ||
    /^[a-z]:/i.test(name) ||
    name.includes("\\") ||
    name.split("/").some((part) => !part || part === "." || part === "..")
  );
}

function validatedFiles(input: AgentSourceSnapshot): SkillFiles {
  if (
    !input.coordinate.trim() ||
    input.coordinate.includes("\0") ||
    Buffer.from(input.coordinate).toString("utf8") !== input.coordinate
  ) {
    throw new AgentSourceError("Agent source coordinate must be nonempty UTF-8 text without NUL");
  }
  for (const [name, text] of Object.entries(input.files)) {
    if (!isPackagePath(name)) {
      throw new AgentSourceError(`Invalid Agent source file path: ${name}`);
    }
    if (
      typeof text !== "string" ||
      text.includes("\0") ||
      Buffer.from(text).toString("utf8") !== text
    ) {
      throw new AgentSourceError(
        `Agent source ${name} isn't plain text: it holds a NUL byte or isn't valid UTF-8`,
      );
    }
  }
  return input.files;
}

const RESTRICTING_KEYS = new Set(["permission", "disallowed-tools"]);

export const losesRestriction = (item: PackageDiagnostic): boolean =>
  item.code === "field.restriction-lost" ||
  (item.code === "field.retired" && RESTRICTING_KEYS.has(String(item.path[0])));

const quoted = (message: string, pattern: RegExp) => pattern.exec(message)?.slice(1);

const fromMars = (file: string, diagnostic: Diagnostic): PackageDiagnostic => {
  const base = {
    file,
    code: diagnostic.code,
    severity: diagnostic.severity,
    path: diagnostic.path,
    message: diagnostic.message,
  };
  switch (diagnostic.code) {
    case "definition.duplicate-name": {
      const [name, other] =
        quoted(diagnostic.message, /name `([^`]+)` is also the name of `([^`]+)`/) ?? [];
      return {
        ...base,
        severity: "warning",
        message:
          name && other
            ? `\`${file}\` and \`${other}\` are both named \`${name}\`; both work here`
            : "Another file of this package has this name; both work here",
      };
    }
    case "field.retired": {
      const key = String(diagnostic.path[0] ?? "");
      return RESTRICTING_KEYS.has(key)
        ? { ...base, message: `\`${key}\` is no longer read, so this Agent is not limited by it.` }
        : base;
    }
    default:
      return base;
  }
};
const flow = (
  file: string,
  code: string,
  message: string,
  severity: "error" | "warning" = "error",
  path: (string | number)[] = [],
): PackageDiagnostic => ({ file, code: `flow.${code}`, severity, path, message });

const foundIn = (verdict: Check, file: string): PackageDiagnostic[] =>
  (verdict.diagnostics[file] ?? [])
    .filter((item) => !item.code.startsWith("skill-ref."))
    .map((item) => fromMars(file, item));

function compileManifest(
  verdict: Check,
  files: SkillFiles,
  problems: Record<string, string>,
): PackageDiagnostic[] {
  if (Object.hasOwn(problems, MANIFEST_PATH)) {
    return [flow(MANIFEST_PATH, "file-unreadable", problems[MANIFEST_PATH])];
  }
  if (files[MANIFEST_PATH] === undefined) {
    return [flow(MANIFEST_PATH, "manifest-missing", "The package has no mars.toml")];
  }
  return foundIn(verdict, MANIFEST_PATH);
}

export function manifestFindings(pkg: CompiledPackage, held: ReadonlySet<string>) {
  return pkg.dependencies
    .filter(({ name }) => !held.has(name))
    .map(({ name, url }) => ({
      ...flow(
        MANIFEST_PATH,
        "dependency-missing",
        `Dependency "${name}" isn't imported at this level`,
        "warning",
        ["dependencies", name],
      ),
      dependencyUrl: url,
    }));
}

function readSkills(
  prepared: Prepared,
  verdict: Check,
  problems: Record<string, string>,
  packageErrors: PackageDiagnostic[],
): Map<string, PackageDiagnostic[]> {
  const skills = new Map<string, PackageDiagnostic[]>();
  for (const definition of prepared.definitions) {
    if (definition.kind !== "skill") continue;
    skills.set(definition.slug, [...packageErrors, ...foundIn(verdict, definition.source_path)]);
  }
  for (const [path, message] of Object.entries(problems)) {
    const slug = skillSlugOf(path);
    if (slug !== undefined) skills.set(slug, [flow(path, "file-unreadable", message)]);
  }
  return skills;
}

interface Draft {
  slug: string;
  file: string;
  fields: AgentFields | null;
  body: string;
  errors: PackageDiagnostic[];
  warnings: PackageDiagnostic[];
  tools: ToolMetadata;
}

function problemAgent(slug: string, file: string, errors: PackageDiagnostic[]): Draft {
  return {
    slug,
    file,
    fields: null,
    body: "",
    errors,
    warnings: [],
    tools: {},
  };
}

function draftAgent(
  slug: string,
  file: string,
  prepared: Prepared,
  verdict: Check,
  packageErrors: PackageDiagnostic[],
): Draft {
  const definition = prepared.definitions.find((item) => item.source_path === file);
  if (definition?.kind !== "agent") {
    return problemAgent(
      slug,
      file,
      packageErrors.length
        ? packageErrors
        : [flow(file, "file-unreadable", "Mars did not read this file as an Agent")],
    );
  }
  const { reading } = definition;
  const draft: Draft = {
    slug,
    file,
    fields: reading.fields,
    body: bodyOf(reading),
    errors: [...packageErrors],
    warnings: [],
    tools: {},
  };
  for (const item of foundIn(verdict, file)) {
    (isError(item) ? draft.errors : draft.warnings).push(item);
  }
  const { fields } = reading;
  if (!fields) return draft;

  if (fields.tools.length || reading.frontmatter.some(([key]) => key === "tools")) {
    draft.tools = projectTools(fields.tools, (code, message, index) => {
      const path = index === undefined ? ["tools"] : ["tools", index];
      draft.warnings.push(flow(file, code, message, "warning", path));
    });
  }
  return draft;
}

function definitionOf(draft: Draft): CompiledAgentDefinition {
  const fields = draft.fields as AgentFields;
  const effort = fields.effort === "auto" ? null : fields.effort;
  const models = modelEntries(fields);
  const metadata: NormalizedAgentMetadata = {
    ...(fields.name !== null ? { name: fields.name } : {}),
    ...(fields.description !== null ? { description: fields.description } : {}),
    ...(fields.mode !== null ? { mode: fields.mode } : {}),
    "model-invocable": fields["model-invocable"],
    "user-invocable": fields["user-invocable"],
    ...(effort !== null ? { effort } : {}),
    ...(models.length ? { models } : {}),
    skills: fields.skills,
    subagents: fields.subagents,
    ...(fields.sandbox !== null ? { sandbox: fields.sandbox } : {}),
    ...draft.tools,
  };
  return { schemaVersion: 1, systemPrompt: draft.body, metadata };
}
