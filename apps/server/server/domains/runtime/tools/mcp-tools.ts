import type { McpCallResult, McpDescribeResult, McpRunResult } from "@meridian/contracts/mcp";
import type { JsonObject, ToolContentPart } from "@meridian/contracts/threads";
import { z } from "zod";
import type { ConnectionsPort, ScriptLimitsPort } from "../ports/connections.js";
import { renderInputSchema } from "./invalid-arguments.js";
import { modelToolSchema } from "./model-tool-schema.js";
import type {
  ResolvedToolSurface,
  ToolCallInput,
  ToolHandlerContext,
  ToolRegistration,
} from "./types.js";

const DescribeInputSchema = z
  .object({
    tools: z
      .array(z.string().min(1))
      .min(1)
      .max(20)
      .describe("Names (e.g. save_agents, notes/search_notes, notes)."),
  })
  .strict();

const CallInputSchema = z
  .object({
    tool: z
      .string()
      .min(1)
      .refine((name) => name !== "mcp_call", "mcp_call cannot call itself.")
      .describe("Tool name (e.g. save_agents or notes/search_notes)."),
    arguments: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

export function wrappedBuiltinCall(
  call: ToolCallInput,
  held: ResolvedToolSurface["builtins"],
): ToolCallInput | undefined {
  if (call.name !== "mcp_call" || call.argumentsParseError) return;
  const input = CallInputSchema.safeParse(call.arguments);
  if (input.success && held.has(input.data.tool)) {
    return { id: call.id, name: input.data.tool, arguments: input.data.arguments };
  }
}

const RunInputSchema = z
  .object({
    code: z.string().min(1),
  })
  .strict();

const runDescription = (limits: ScriptLimitsPort) =>
  `Run an async JavaScript function body; return JSON. Use mcp_call for deferred built-ins.
await call("<connection>/<tool>", { ...args }) returns a parsed object, array or text. A wrong field name gives an empty result, not an error. Failed calls throw the server's error.
No imports, fetch, timers or files. Type annotations are allowed. console.log follows the result.
Limits: ${limits.wallMs / 1000} seconds, ${limits.maxValueBytes / 1_000_000} MB returned.`;

const text = (value: string): ToolContentPart => ({ type: "text", text: value || '""' });

function callerOf(ctx: ToolHandlerContext, operation: "call" | "describe" | "run") {
  if (!ctx.responseIdentity || !ctx.toolCallId)
    throw new Error("A connection tool needs the model response that called it");
  return {
    threadId: ctx.threadId,
    turnId: ctx.turnId,
    modelResponseId: ctx.responseIdentity.modelResponseId,
    toolCallId: ctx.toolCallId,
    signal: ctx.signal,
    connections:
      ctx.held && (operation === "run" || ctx.held.connections.grant[operation])
        ? ctx.held.connections.triples
        : [],
  };
}

async function describeTools(
  connections: ConnectionsPort,
  ctx: ToolHandlerContext,
  names: string[],
): Promise<{ result: McpDescribeResult; isError: boolean }> {
  const builtin: McpDescribeResult = { items: [], text: "" };
  const external: string[] = [];
  const definitions: string[] = [];
  const held = [...(ctx.held?.deferred ?? [])];
  for (const name of names) {
    const tool = ctx.held?.builtins.get(name);
    if (tool) {
      builtin.items.push({ name, kind: "tool", connection: null, tool: name });
      definitions.push(`${name} — ${tool.description}\n${renderInputSchema(tool)}`);
    } else {
      external.push(name);
    }
  }

  builtin.text = definitions.join("\n\n---\n\n");
  if (!external.length) {
    return { result: builtin, isError: builtin.items.every((item) => item.kind === "unknown") };
  }
  const described = await connections.describe(callerOf(ctx, "describe"), {
    names: external,
    heldDeferred: held,
  });
  if (!builtin.items.length) return described;
  return {
    isError: false,
    result: {
      items: [...builtin.items, ...described.result.items],
      text: [builtin.text, described.result.text].join("\n\n---\n\n"),
    },
  };
}

export function createMcpToolRegistrations(connections: ConnectionsPort): ToolRegistration[] {
  return [
    {
      source: "mcp",
      definition: {
        type: "function",
        name: "mcp_describe",
        description:
          "Read a built-in or connection tool's description and input schema. Pass a connection name to list its tools.",
        inputSchema: modelToolSchema(DescribeInputSchema),
      },
      input: DescribeInputSchema,
      historySummary: (_input, result) =>
        `${(result as unknown as McpDescribeResult).items?.length ?? 0} read`,
      renderResult: (result) => [text((result as unknown as McpDescribeResult).text)],
      execution: {
        type: "server",
        handler: async (input: unknown, ctx: ToolHandlerContext) => {
          const { result, isError } = await describeTools(
            connections,
            ctx,
            (input as z.output<typeof DescribeInputSchema>).tools,
          );
          return isError ? { isError: true as const, output: result } : result;
        },
      },
    },
    {
      source: "mcp",
      definition: {
        type: "function",
        name: "mcp_run",
        description: runDescription(connections.scriptLimits),
        inputSchema: modelToolSchema(RunInputSchema),
      },
      input: RunInputSchema,
      sequential: true,
      historySummary: (_input, result) => (result as unknown as McpRunResult).ended,
      renderResult: (result) => [text((result as unknown as McpRunResult).text)],
      execution: {
        type: "server",
        handler: async (input: unknown, ctx: ToolHandlerContext) => {
          const { result, isError } = await connections.run(callerOf(ctx, "run"), {
            code: (input as z.output<typeof RunInputSchema>).code,
            emit: (event) => ctx.emitConnectionCall?.(event),
            wrongCall: (kind, attempted) => ctx.reportWrongCall?.(kind, attempted),
          });
          return isError ? { isError: true as const, output: result } : result;
        },
      },
    },
    {
      source: "mcp",
      definition: {
        type: "function",
        name: "mcp_call",
        description:
          "Call a built-in other than mcp_call by name, or a connection tool by <connection>/<tool>. Use mcp_describe for its input schema.",
        inputSchema: modelToolSchema(CallInputSchema),
      },
      input: CallInputSchema,
      historySummary: (_input, result) => (result as unknown as McpCallResult).outcome,
      renderResult: (result) => {
        const call = result as unknown as McpCallResult;
        const said = call.reply?.text ?? call.message ?? "";
        return [
          text(call.schema ? `${said}\n\n${call.schema}` : said),
          ...(call.reply?.media ?? []),
        ];
      },
      execution: {
        type: "server",
        handler: async (input: unknown, ctx: ToolHandlerContext) => {
          const parsed = input as z.output<typeof CallInputSchema>;
          const held = [...(ctx.held?.deferred ?? [])];
          const { result, isError } = await connections.call(callerOf(ctx, "call"), {
            id: parsed.tool,
            heldDeferred: held,
            arguments: parsed.arguments as JsonObject,
          });
          return isError ? { isError: true as const, output: result } : result;
        },
      },
    },
  ];
}
