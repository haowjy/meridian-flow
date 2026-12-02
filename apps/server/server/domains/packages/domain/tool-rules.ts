import { isAgentTool, OPT_IN_TOOLS, TOOL_CATALOG } from "@meridian/contracts/agents";
import { projectRules } from "./mars.js";

type Rule = Parameters<typeof projectRules>[0][number];
export type ToolMetadata = { tools?: string[]; "disallowed-tools"?: string[] };

export function projectTools(
  rules: Rule[],
  warn?: (code: string, message: string, index: number) => void,
): ToolMetadata {
  const projection = projectRules(rules, "meridian-flow");
  const grants = new Set([...projection.allow, ...projection.ask]);
  const extraDenies = new Set<string>();
  const broadened: Rule[] = [];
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
      } else {
        warn?.("tools-unscopable", `Tool rule ${named} is ignored; Flow can't scope it`, index);
      }
    } else if (status === "unknown") {
      warn?.("tools-unknown", `Tool rule ${named} is ignored: ${note ?? "unknown tool"}`, index);
    }
  });
  const broadDenies = broadened.length ? projectRules(broadened, "meridian-flow").deny : [];
  const denies = new Set([...projection.deny, ...broadDenies, ...extraDenies]);
  const optIn = OPT_IN_TOOLS.filter((name) => grants.has(name) && !denies.has(name));
  const tools =
    projection.default === "deny"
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
      const projected = projectTools([{ capability, action: "deny" }]);
      // With only denies, an allow-list means Mars read a deny for the wildcard.
      return projected.tools
        ? [...TOOL_CATALOG, ...OPT_IN_TOOLS].filter((name) => name !== "return_result")
        : (projected["disallowed-tools"] ?? []);
    } catch (error) {
      // Unlike file rules, spawn's strings have not been parsed by Mars. One bad key can't drop other denies.
      if (error instanceof Error && "code" in error && error.code === "input.invalid") return [];
      throw error;
    }
  });
}
