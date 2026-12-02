import {
  isAgentTool,
  OPT_IN_TOOLS,
  type ReasoningLevel,
  TOOL_CATALOG,
} from "@meridian/contracts/agents";
import { canonicalizeJsonObject } from "../../../shared/canonical-json.js";
import { sha256 } from "./helpers.js";
import {
  type AgentFields,
  agentSlugOf,
  bodyOf,
  type Check,
  checkFiles,
  type Diagnostic,
  GRAMMAR_VERSION,
  MANIFEST_PATH,
  type Prepared,
  projectRules,
  readPackage,
  skillSlugOf,
} from "./mars.js";
import type { SkillFiles } from "./types.js";

export class AgentSourceError extends Error {}

export interface AgentSourceSnapshot {
  coordinate: string;
  files: SkillFiles;
  problems?: Record<string, string>;
}

export interface PackageDiagnostic {
  file: string;
  code: string;
  severity: "error" | "warning" | "info";
  path: (string | number)[];
  message: string;
}

export interface NormalizedAgentMetadata {
  name?: string;
  description?: string;
  model?: string;
  effort?: ReasoningLevel;
  mode?: "primary" | "subagent";
  permission?: "read" | "edit";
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
  const manifest = manifestFindings(prepared, verdict, files, problems);
  const packageErrors = manifest.filter(isError);
  const skills = readSkills(prepared, verdict, problems);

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
    const definition = draft.errors.length === 0 ? definitionOf(draft, drafts, skills) : null;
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
    findings: distinct([
      ...manifest,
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
    case "skill-ref.missing":
    case "skill-ref.provider":
      return { ...base, severity: "warning" };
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
  (verdict.diagnostics[file] ?? []).map((item) => fromMars(file, item));

function manifestFindings(
  prepared: Prepared,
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
  const findings = foundIn(verdict, MANIFEST_PATH);
  for (const { name } of verdict.missing_dependencies) {
    findings.push(
      flow(
        MANIFEST_PATH,
        "dependency-missing",
        `Dependency "${name}" isn't in this package, and Flow can't fetch it`,
        "warning",
        ["dependencies", name],
      ),
    );
  }
  for (const { name } of verdict.unreadable_dependencies) {
    findings.push(
      flow(
        MANIFEST_PATH,
        "dependency-unreadable",
        `Dependency "${name}" can't be read`,
        "warning",
        ["dependencies", name],
      ),
    );
  }
  const { classification } = prepared;
  if (
    classification.kind !== "schema-1" &&
    !findings.some((item) => item.code === "toml.invalid")
  ) {
    const schema = classification.kind === "schema-newer" ? ` ${classification.schema}` : "";
    findings.push(
      flow(
        MANIFEST_PATH,
        "package-not-schema-1",
        `Mars reads this package as ${classification.kind}${schema}, not schema 1; Flow reads only schema 1 packages as written`,
      ),
    );
  }
  return findings;
}

function readSkills(
  prepared: Prepared,
  verdict: Check,
  problems: Record<string, string>,
): Map<string, PackageDiagnostic[]> {
  const skills = new Map<string, PackageDiagnostic[]>();
  for (const definition of prepared.definitions) {
    if (definition.kind !== "skill") continue;
    skills.set(definition.slug, foundIn(verdict, definition.source_path));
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
  permission: "read" | "edit" | undefined;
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
    permission: undefined,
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
    permission: undefined,
    tools: {},
  };
  for (const item of foundIn(verdict, file)) {
    (isError(item) ? draft.errors : draft.warnings).push(item);
  }
  const { fields } = reading;
  if (!fields) return draft;

  draft.permission = flowPermission(reading.frontmatter, file, draft.warnings);
  if (fields.sandbox === "read-only") draft.permission = "read";
  if (fields.tools.length) draft.tools = projectTools(fields.tools, file, draft.warnings);
  if (fields["model-policies"].length) {
    draft.warnings.push(
      flow(file, "model-policies-ignored", "model-policies are read, not applied", "warning"),
    );
  }
  return draft;
}

type ToolMetadata = Pick<NormalizedAgentMetadata, "tools" | "disallowed-tools">;

function projectTools(
  rules: AgentFields["tools"],
  file: string,
  warnings: PackageDiagnostic[],
): ToolMetadata {
  const projection = projectRules(rules, "meridian-flow");
  const extraGrants = new Set<string>();
  const extraDenies = new Set<string>();
  const broadened: AgentFields["tools"] = [];
  projection.rules.forEach(({ rule, status, note }, index) => {
    const { capability, pattern, action } = rule;
    const warn = (code: string, message: string) =>
      warnings.push(flow(file, code, message, "warning", ["tools", index]));
    // Mars does not name every tool Flow publishes (including opt-in tools).
    const flowTool = (status === "unknown" || status === "absent") && isAgentTool(capability);
    if (flowTool && pattern === null) {
      (action === "deny" ? extraDenies : extraGrants).add(capability);
      return;
    }
    const named = pattern === null ? capability : `${capability}(${pattern})`;
    if (flowTool || status === "unscopable") {
      if (action === "deny") {
        if (flowTool) extraDenies.add(capability);
        else broadened.push({ ...rule, pattern: null });
        warn("tools-unscopable", `Tool rule ${named} denies all uses of ${capability} in Flow`);
      } else {
        warn("tools-unscopable", `Tool rule ${named} is ignored; Flow can't scope it`);
      }
    } else if (status === "unknown") {
      warn("tools-unknown", `Tool rule ${named} is ignored: ${note ?? "unknown tool"}`);
    }
  });

  const lowered = broadened.length
    ? projectRules([...rules, ...broadened], "meridian-flow")
    : projection;
  const denies = new Set([...lowered.deny, ...extraDenies]);
  const grants = new Set([...lowered.allow, ...lowered.ask, ...extraGrants]);
  const optIn = OPT_IN_TOOLS.filter((name) => grants.has(name) && !denies.has(name));
  const tools =
    lowered.default === "deny"
      ? [...grants].filter((name) => isAgentTool(name) && !denies.has(name))
      : optIn.length
        ? [...TOOL_CATALOG, ...optIn]
        : undefined;
  return {
    ...(tools ? { tools } : {}),
    ...(denies.size ? { "disallowed-tools": [...denies] } : {}),
  };
}

type Frontmatter = [string, unknown][];
const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function flowPermission(
  frontmatter: Frontmatter,
  file: string,
  warnings: PackageDiagnostic[],
): "read" | "edit" | undefined {
  const overrides = frontmatter.find(([key]) => key === "harness-overrides")?.[1];
  if (!isMap(overrides)) return undefined;
  const block = overrides["meridian-flow"];
  if (!isMap(block)) return undefined;
  const path = ["harness-overrides", "meridian-flow"];
  for (const key of Object.keys(block)) {
    if (key !== "permission") {
      warnings.push(
        flow(file, "key-unknown", `Unknown key "${key}"; only permission is read`, "warning", [
          ...path,
          key,
        ]),
      );
    }
  }
  if (!Object.hasOwn(block, "permission")) return undefined;
  const value = block.permission;
  if (value !== "read" && value !== "edit") {
    warnings.push(
      flow(
        file,
        "permission-invalid",
        'Invalid permission; this Agent runs with "read" permission',
        "warning",
        [...path, "permission"],
      ),
    );
    return "read";
  }
  return value;
}

function definitionOf(
  draft: Draft,
  drafts: ReadonlyMap<string, Draft>,
  skills: ReadonlyMap<string, PackageDiagnostic[]>,
): CompiledAgentDefinition {
  const fields = draft.fields as AgentFields;
  const subagents = fields.subagents.filter((name) => {
    const target = drafts.get(name);
    if (target && target.errors.length === 0) return true;
    draft.warnings.push(
      target
        ? flow(draft.file, "subagent-unavailable", `Subagent "${name}" is unavailable`, "warning", [
            "subagents",
          ])
        : flow(
            draft.file,
            "subagent-missing",
            `Subagent "${name}" is not in this package`,
            "warning",
            ["subagents"],
          ),
    );
    return false;
  });
  const filterSkills = (key: "load" | "available") =>
    fields.skills[key].filter((name) => {
      const skill = skills.get(name);
      const error = skill?.find(isError);
      if (skill && !error) return true;
      // Mars omits missing-reference findings when the dependency graph is incomplete.
      const alreadyReported = draft.warnings.some(
        (item) =>
          (item.code === "skill-ref.missing" || item.code === "skill-ref.provider") &&
          item.message.includes(`references skill \`${name}\``),
      );
      if (error || !alreadyReported) {
        draft.warnings.push(
          error
            ? flow(
                draft.file,
                "skill-unavailable",
                `Skill "${name}" has a problem: ${error.message}`,
                "warning",
                ["skills", key],
              )
            : flow(
                draft.file,
                "skill-missing",
                `Skill "${name}" is not in this package`,
                "warning",
                ["skills", key],
              ),
        );
      }
      return false;
    });
  const effort = fields.effort === "auto" ? null : fields.effort;
  const metadata: NormalizedAgentMetadata = {
    ...(fields.name !== null ? { name: fields.name } : {}),
    ...(fields.description !== null ? { description: fields.description } : {}),
    ...(fields.model !== null ? { model: fields.model } : {}),
    ...(fields.mode !== null ? { mode: fields.mode } : {}),
    "model-invocable": fields["model-invocable"],
    "user-invocable": fields["user-invocable"],
    ...(effort !== null ? { effort } : {}),
    skills: { load: filterSkills("load"), available: filterSkills("available") },
    subagents,
    ...(draft.permission !== undefined ? { permission: draft.permission } : {}),
    ...draft.tools,
  };
  return { schemaVersion: 1, systemPrompt: draft.body, metadata };
}
