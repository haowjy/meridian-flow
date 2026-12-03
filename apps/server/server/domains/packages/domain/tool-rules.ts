import {
  DOCUMENT_EDIT_CAPABILITY,
  isAgentTool,
  isDocumentEditCapability,
  TOOL_CATALOG,
} from "@meridian/contracts/agents";
import { projectRules } from "./mars.js";

type Rule = Parameters<typeof projectRules>[0][number];
export type ToolMetadata = { tools?: string[]; "disallowed-tools"?: string[] };
type ToolWarning = (code: string, message: string, index?: number) => void;

function flowCapability(name: string): string {
  return isDocumentEditCapability(name) ? DOCUMENT_EDIT_CAPABILITY : name;
}

function lowerRules(rules: Rule[], warn?: ToolWarning) {
  const projection = projectRules(rules, "meridian-flow");
  const grants = new Set([...projection.allow, ...projection.ask].map(flowCapability));
  const extraDenies = new Set<string>();
  const broadened: Rule[] = [];
  const scopedWrites: { name: string; index: number }[] = [];
  projection.rules.forEach(({ rule, status, note }, index) => {
    const { capability, pattern, action } = rule;
    const flowTool =
      (status === "unknown" || status === "absent") &&
      (isAgentTool(capability) || isDocumentEditCapability(capability));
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
  const denies = new Set([...projection.deny, ...broadDenies, ...extraDenies].map(flowCapability));
  return { grants, denies, defaultAction: projection.default, scopedWrites };
}

export function projectTools(rules: Rule[], warn: ToolWarning): ToolMetadata {
  const { grants, denies, defaultAction, scopedWrites } = lowerRules(rules, warn);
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
  };
}

export function projectSpawnDenials(names: string[]): string[] {
  return names.flatMap((capability) => {
    try {
      const { denies, defaultAction } = lowerRules([{ capability, action: "deny" }]);
      return defaultAction === "deny"
        ? TOOL_CATALOG.filter((name) => name !== "return_result")
        : [...denies];
    } catch (error) {
      // Unlike file rules, spawn's strings have not been parsed by Mars. One bad key can't drop other denies.
      if (error instanceof Error && "code" in error && error.code === "input.invalid") return [];
      throw error;
    }
  });
}
