import { isAgentTool, OPT_IN_TOOLS, TOOL_CATALOG } from "@meridian/contracts/agents";
import { projectRules } from "./mars.js";

type Rule = Parameters<typeof projectRules>[0][number];
export type ToolMetadata = { tools?: string[]; "disallowed-tools"?: string[] };
type ToolWarning = (code: string, message: string, index?: number) => void;

function lowerRules(rules: Rule[], warn?: ToolWarning) {
  const projection = projectRules(rules, "meridian-flow");
  const grants = new Set([...projection.allow, ...projection.ask]);
  const extraDenies = new Set<string>();
  const broadened: Rule[] = [];
  const scopedWrites: { name: string; index: number }[] = [];
  projection.rules.forEach(({ rule, status, note }, index) => {
    const { capability, pattern, action } = rule;
    const flowTool = (status === "unknown" || status === "absent") && isAgentTool(capability);
    if (flowTool && pattern === null) {
      (action === "deny" ? extraDenies : grants).add(capability);
      return;
    }
    const named = pattern === null ? capability : `${capability}(${pattern})`;
    if (flowTool || status === "unscopable") {
      if (action === "deny") {
        if (flowTool) extraDenies.add(capability);
        else broadened.push({ ...rule, pattern: null });
        warn?.(
          "tools-unscopable",
          `Tool rule ${named} denies all uses of ${capability} in Flow`,
          index,
        );
      } else if (capability === "write" || capability === "edit") {
        scopedWrites.push({ name: named, index });
      } else {
        warn?.("tools-unscopable", `Tool rule ${named} is ignored; Flow can't scope it`, index);
      }
    } else if (status === "unknown") {
      warn?.("tools-unknown", `Tool rule ${named} is ignored: ${note ?? "unknown tool"}`, index);
    }
  });
  const broadDenies = broadened.length ? projectRules(broadened, "meridian-flow").deny : [];
  const denies = new Set([...projection.deny, ...broadDenies, ...extraDenies]);
  return { grants, denies, defaultAction: projection.default, scopedWrites };
}

export function projectTools(rules: Rule[], warn: ToolWarning): ToolMetadata {
  const { grants, denies, defaultAction, scopedWrites } = lowerRules(rules, warn);
  // A list of grants limits document access unless it grants unscoped write or a wildcard.
  const listsGrants = rules.some(({ action }) => action !== "deny");
  if (defaultAction === "deny" || (defaultAction !== "allow" && listsGrants)) {
    if (!grants.has("write")) denies.add("write");
  }
  for (const { name, index } of scopedWrites) {
    warn(
      "tools-unscopable",
      denies.has("write")
        ? `This Agent can't change documents: Flow can't limit writes to the paths in ${name}`
        : `Tool rule ${name} is ignored; Flow can't limit writes to those paths`,
      index,
    );
  }
  const optIn = OPT_IN_TOOLS.filter((name) => grants.has(name) && !denies.has(name));
  if (optIn.includes("save_agents") && denies.has("write")) {
    warn("tools-save-needs-write", "This Agent can't save Agent files without write");
  }
  const tools =
    defaultAction === "deny"
      ? [...grants].filter((name) => isAgentTool(name) && !denies.has(name))
      : optIn.length
        ? [...TOOL_CATALOG, ...optIn]
        : undefined;
  return {
    ...(tools ? { tools } : {}),
    ...(denies.size ? { "disallowed-tools": [...denies] } : {}),
  };
}

export function projectSpawnDenials(names: string[]): string[] {
  return names.flatMap((capability) => {
    try {
      const { denies, defaultAction } = lowerRules([{ capability, action: "deny" }]);
      return defaultAction === "deny"
        ? [...TOOL_CATALOG, ...OPT_IN_TOOLS].filter((name) => name !== "return_result")
        : [...denies];
    } catch (error) {
      // Unlike file rules, spawn's strings have not been parsed by Mars. One bad key can't drop other denies.
      if (error instanceof Error && "code" in error && error.code === "input.invalid") return [];
      throw error;
    }
  });
}
