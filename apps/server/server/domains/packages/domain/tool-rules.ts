import {
  type BashPolicy,
  DOCUMENT_EDIT_CAPABILITY,
  isAgentTool,
  isDocumentEditCapability,
  TOOL_CATALOG,
} from "@meridian/contracts/agents";
import { matchToolPattern, projectRules } from "./mars.js";

type Rule = Parameters<typeof projectRules>[0][number];
export type ToolMetadata = {
  tools?: string[];
  "disallowed-tools"?: string[];
  "bash-policy"?: BashPolicy;
  "skill-deny"?: string[];
};
type ToolWarning = (code: string, message: string, index?: number) => void;

function flowCapability(name: string): string {
  return isDocumentEditCapability(name) ? DOCUMENT_EDIT_CAPABILITY : name;
}

function lowerRules(rules: Rule[], warn?: ToolWarning) {
  const projection = projectRules(rules, "meridian-flow");
  const isScope = (name: string) => name.startsWith("bash(") || name.startsWith("skill(");
  const scopedDenies = (capability: string) =>
    projection.deny
      .filter((name) => name.startsWith(`${capability}(`))
      .map((name) => name.slice(capability.length + 1, -1));
  const grants = new Set(
    [...projection.allow, ...projection.ask].filter((name) => !isScope(name)).map(flowCapability),
  );
  const extraDenies = new Set<string>();
  const broadened: Rule[] = [];
  const scopedWrites: { name: string; index: number }[] = [];
  projection.rules.forEach(({ rule, status, note }, index) => {
    const { capability, pattern, action } = rule;
    if (capability === "bash" && pattern !== null) {
      if (action !== "deny") {
        warn?.(
          "tools-unscopable",
          `Tool rule bash(${pattern}) is ignored; Flow only supports scoped bash denies`,
          index,
        );
      }
      return;
    }
    if (capability === "skill" && pattern !== null) {
      if (note) warn?.("tools-unscopable", `Tool rule skill(${pattern}): ${note}`, index);
      return;
    }
    const flowTool =
      status === "unknown" && (isAgentTool(capability) || isDocumentEditCapability(capability));
    if (flowTool && pattern === null) {
      (action === "deny" ? extraDenies : grants).add(flowCapability(capability));
      return;
    }
    const named = pattern === null ? capability : `${capability}(${pattern})`;
    if (flowTool || status === "unscopable") {
      if (action === "deny") {
        if (flowTool) extraDenies.add(flowCapability(capability));
        else broadened.push({ ...rule, pattern: null });
        warn?.(
          "tools-unscopable",
          `Tool rule ${named} denies all uses of ${capability} in Flow`,
          index,
        );
      } else if (isDocumentEditCapability(capability)) {
        scopedWrites.push({ name: named, index });
      } else {
        warn?.("tools-unscopable", `Tool rule ${named} is ignored; Flow can't scope it`, index);
      }
    } else if (status === "unknown") {
      warn?.("tools-unknown", `Tool rule ${named} is ignored: ${note ?? "unknown tool"}`, index);
    }
  });
  const broadDenies = broadened.length ? projectRules(broadened, "meridian-flow").deny : [];
  const denies = new Set(
    [...projection.deny.filter((name) => !isScope(name)), ...broadDenies, ...extraDenies].map(
      flowCapability,
    ),
  );
  return {
    grants,
    denies,
    bashDeny: scopedDenies("bash"),
    skillDeny: scopedDenies("skill"),
    defaultAction: projection.default,
    scopedWrites,
  };
}

export function projectTools(rules: Rule[], warn: ToolWarning): ToolMetadata {
  const { grants, denies, bashDeny, skillDeny, defaultAction, scopedWrites } = lowerRules(
    rules,
    warn,
  );
  if (defaultAction === "deny" && !grants.has(DOCUMENT_EDIT_CAPABILITY))
    denies.add(DOCUMENT_EDIT_CAPABILITY);
  for (const { name, index } of scopedWrites) {
    const access = denies.has(DOCUMENT_EDIT_CAPABILITY)
      ? "This Agent is read-only"
      : "This Agent can still write outside those paths";
    warn(
      "tools-unscopable",
      `Tool rule ${name} is ignored; Flow can't limit writes to those paths. ${access}`,
      index,
    );
  }
  if (
    grants.has("save_agents") &&
    !denies.has("save_agents") &&
    denies.has(DOCUMENT_EDIT_CAPABILITY)
  ) {
    warn(
      "tools-save-needs-write",
      "This Agent can't save Agent files without document edit access",
    );
  }
  const tools =
    defaultAction === "deny"
      ? [...grants].filter(
          (name) => (isAgentTool(name) || name === DOCUMENT_EDIT_CAPABILITY) && !denies.has(name),
        )
      : undefined;
  return {
    ...(tools ? { tools } : {}),
    ...(denies.size ? { "disallowed-tools": [...denies] } : {}),
    ...(bashDeny.length && !denies.has("bash") && (!tools || tools.includes("bash"))
      ? { "bash-policy": { deny: bashDeny } }
      : {}),
    ...(skillDeny.length && !denies.has("skill") ? { "skill-deny": skillDeny } : {}),
  };
}

export function deniesSkill(
  policy: Pick<ToolMetadata, "disallowed-tools" | "skill-deny"> | undefined,
  name: string,
): boolean {
  return (
    policy?.["disallowed-tools"]?.includes("skill") === true ||
    (policy?.["skill-deny"]?.some((pattern) => matchToolPattern("skill", pattern, name) === true) ??
      false)
  );
}

export function projectSpawnDenials(names: string[]): {
  tools: string[];
  bashDeny: string[];
  skillDeny: string[];
} {
  const tools = new Set<string>();
  const bashPatterns = new Set<string>();
  const skillPatterns = new Set<string>();
  for (const capability of names) {
    try {
      const { denies, bashDeny, skillDeny, defaultAction } = lowerRules([
        { capability, action: "deny" },
      ]);
      const deniedTools =
        defaultAction === "deny" ? TOOL_CATALOG.filter((name) => name !== "return_result") : denies;
      for (const tool of deniedTools) tools.add(tool);
      for (const pattern of bashDeny) bashPatterns.add(pattern);
      for (const pattern of skillDeny) skillPatterns.add(pattern);
    } catch (error) {
      // Unlike file rules, spawn's strings have not been parsed by Mars. One bad key can't drop other denies.
      if (error instanceof Error && "code" in error && error.code === "input.invalid") continue;
      throw error;
    }
  }
  return { tools: [...tools], bashDeny: [...bashPatterns], skillDeny: [...skillPatterns] };
}
