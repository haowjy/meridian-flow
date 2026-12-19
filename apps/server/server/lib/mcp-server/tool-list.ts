import {
  DOCUMENT_MUTATION_TOOLS,
  projectToolPolicy,
  type ToolPolicy,
} from "@meridian/contracts/agents";
import type { UserId } from "@meridian/contracts/runtime";
import type { JsonObject } from "@meridian/contracts/threads";
import type { Tool } from "@meridian-flow/runtime/gateway";
import type { ListToolsResult } from "@modelcontextprotocol/server";
import type {
  ToolMcpOverride,
  ToolRegistration,
  ToolRegistry,
} from "../../domains/runtime/index.js";

export type McpSurface = "runner" | "connectedApp";

// Connected-app tools/list arrives before space open, so it has no chat; project No Agent's policy
// the same way in-app threads do.
export const CONNECTED_APP_MCP_POLICY: ToolPolicy = projectToolPolicy({}, "primary", "edit");

const OPEN_WITHOUT_AGENT = 'open the Space again without `agent`: space(command: "open").';

/** What a connected-app call answers when the chat's Agent doesn't use the tool it named. */
export function agentToolLimit(agentName: string, tool: string): string {
  return (DOCUMENT_MUTATION_TOOLS as readonly string[]).includes(tool)
    ? `This chat runs ${agentName}, which doesn't edit documents, so \`${tool}\` doesn't run here. To edit, ${OPEN_WITHOUT_AGENT}`
    : `This chat runs ${agentName}, which doesn't use \`${tool}\`. To use it, ${OPEN_WITHOUT_AGENT}`;
}

export function isReadOnlyMcpCall(
  registration: ToolRegistration,
  args: Record<string, unknown>,
): boolean {
  const readOnly = registration.mcp?.readOnly;
  if (readOnly === true) return true;
  if (typeof readOnly === "function") return readOnly(args as JsonObject);
  return false;
}

export function applyConnectedAppFixedArgs(
  registration: ToolRegistration,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const fixed = registration.mcp?.connectedAppFixedArgs;
  return fixed ? { ...args, ...fixed } : args;
}

function applyMcpDescription(
  description: string,
  override?: ToolMcpOverride["description"],
): string {
  if (!override) return description;
  if ("replace" in override) return override.replace;
  return description ? `${description} ${override.append}` : override.append;
}

function omitSchemaKeys(
  schema: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  if (keys.length === 0) return schema;
  const hidden = new Set(keys);
  const properties =
    typeof schema.properties === "object" &&
    schema.properties !== null &&
    !Array.isArray(schema.properties)
      ? Object.fromEntries(
          Object.entries(schema.properties as Record<string, unknown>).filter(
            ([key]) => !hidden.has(key),
          ),
        )
      : schema.properties;
  const required = Array.isArray(schema.required)
    ? schema.required.filter((entry) => typeof entry === "string" && !hidden.has(entry))
    : schema.required;
  return {
    ...schema,
    ...(properties !== undefined ? { properties } : {}),
    ...(required !== undefined ? { required } : {}),
  };
}

export function withChatArgument(
  schema: Record<string, unknown>,
): ListToolsResult["tools"][number]["inputSchema"] {
  const properties =
    typeof schema.properties === "object" &&
    schema.properties !== null &&
    !Array.isArray(schema.properties)
      ? { ...(schema.properties as Record<string, unknown>) }
      : {};
  properties.chat = {
    type: "string",
    description: 'Chat ID returned by space(command: "open") (e.g. "ashen-vale/c14").',
  };
  const existingRequired = Array.isArray(schema.required)
    ? schema.required.filter((entry): entry is string => typeof entry === "string")
    : [];
  const required = existingRequired.includes("chat")
    ? existingRequired
    : [...existingRequired, "chat"];
  return {
    ...schema,
    properties,
    required,
  } as ListToolsResult["tools"][number]["inputSchema"];
}

function isMcpToolOffered(
  registration: ToolRegistration | undefined,
  surface: McpSurface,
  policy: ToolPolicy,
): registration is ToolRegistration & { mcp: ToolMcpOverride } {
  if (registration?.execution.type !== "server") return false;
  if (!registration.mcp?.offered) return false;
  if (!policy.has(registration.definition.name)) return false;
  if (surface === "runner" && registration.capability !== undefined) return false;
  return true;
}

function projectMcpTool(
  definition: Tool,
  mcp: ToolMcpOverride,
  surface: McpSurface,
): ListToolsResult["tools"][number] {
  const rawSchema = definition.inputSchema as Record<string, unknown>;
  const inputSchema =
    surface === "connectedApp"
      ? withChatArgument(
          omitSchemaKeys(
            rawSchema,
            mcp.connectedAppFixedArgs ? Object.keys(mcp.connectedAppFixedArgs) : [],
          ),
        )
      : (rawSchema as ListToolsResult["tools"][number]["inputSchema"]);
  return {
    name: definition.name,
    description: applyMcpDescription(definition.description, mcp.description),
    inputSchema,
    ...(mcp.readOnly === true ? { annotations: { readOnlyHint: true } } : {}),
  };
}

export async function mcpToolList(input: {
  toolRegistry: ToolRegistry;
  surface: McpSurface;
  userId: UserId;
  policy: ToolPolicy;
}): Promise<ListToolsResult["tools"]> {
  const { toolRegistry, surface, userId, policy } = input;
  const seen = new Set<string>();
  const candidates: Array<ToolRegistration & { mcp: ToolMcpOverride }> = [];

  for (const def of toolRegistry.getDefinitions()) {
    seen.add(def.name);
    const registration = toolRegistry.getRegistration(def.name);
    if (isMcpToolOffered(registration, surface, policy)) {
      candidates.push(registration);
    }
  }
  for (const name of policy) {
    if (seen.has(name)) continue;
    const registration = toolRegistry.getRegistration(name);
    if (registration?.advertise === false && isMcpToolOffered(registration, surface, policy)) {
      candidates.push(registration);
    }
  }

  const resolved = await Promise.all(
    candidates.map(async (registration) => {
      const def = registration.definitionForUser
        ? await registration.definitionForUser(userId)
        : registration.definition;
      return def ? projectMcpTool(def, registration.mcp, surface) : null;
    }),
  );
  return resolved.filter((tool): tool is ListToolsResult["tools"][number] => tool !== null);
}

export async function resolveMcpTool(input: {
  toolRegistry: ToolRegistry;
  surface: McpSurface;
  userId: UserId;
  policy: ToolPolicy;
  name: string;
}): Promise<ToolRegistration | null> {
  const { toolRegistry, surface, userId, policy, name } = input;
  const registration = toolRegistry.getRegistration(name);
  if (!isMcpToolOffered(registration, surface, policy)) return null;
  if (registration.definitionForUser) {
    const def = await registration.definitionForUser(userId);
    if (!def) return null;
  }
  return registration;
}
