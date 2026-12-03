import type { McpCallResult, McpDescribeResult, McpRunResult } from "@meridian/contracts/mcp";
import type { JsonObject, ToolContentPart } from "@meridian/contracts/threads";
import { z } from "zod";
import type { ConnectionsPort, ScriptLimitsPort } from "../ports/connections.js";
import { renderInputSchema } from "./invalid-arguments.js";
import { modelToolSchema } from "./model-tool-schema.js";
import type { ToolCallInput, ToolHandlerContext, ToolRegistration } from "./types.js";

const DescribeInputSchema = z
  .object({
    tools: z
      .array(z.string().min(1))
      .min(1)
      .max(20)
      .describe(
        "A built-in name like save_agents, a connection tool id like notes/search_notes, or a connection name to list its tools.",
      ),
  })
  .strict();

const CallInputSchema = z
  .object({
    tool: z
      .string()
      .min(1)
      .describe(
        "A deferred built-in name like save_agents, or a connection tool id like notes/search_notes.",
      ),
    arguments: z
      .record(z.string(), z.unknown())
      .default({})
      .describe("The tool's arguments, as its input schema says."),
  })
  .strict();

export function deferredBuiltinCall(
  call: ToolCallInput,
  held: (name: string) => boolean,
): ToolCallInput | undefined {
  if (call.name !== "mcp_call" || call.argumentsParseError) return;
  const input = CallInputSchema.safeParse(call.arguments);
  if (input.success && held(input.data.tool)) {
    return { id: call.id, name: input.data.tool, arguments: input.data.arguments };
  }
}

const RunInputSchema = z
  .object({
    code: z.string().min(1).describe("The JavaScript to run: the body of an async function."),
  })
  .strict();

const runDescription = (limits: ScriptLimitsPort) =>
  `Run JavaScript that calls connection tools. For deferred built-ins, use mcp_call instead. The code is the body of an async function: use await, and return the value you want back, as JSON.

Call a tool with: await call("<connection>/<tool>", { ...arguments })
A call gives back the tool's result, already parsed: an object, an array or text. A wrong field name gives an empty result, not an error. A call that fails throws an Error with the server's message.

Nothing else exists: no import, require, fetch, timers or files. console.log is kept and shown after the result. Type annotations are allowed.
Limits: ${limits.wallMs / 1000} seconds, ${limits.maxValueBytes / 1_000_000} MB returned.

Example:
const found = await call("pubmed/pubmed_search_articles", { query: "CRISPR base editing", maxResults: 200 });
const full = await call("pubmed/pubmed_fetch_articles", { pmids: found.pmids });
return full.articles.filter(a => a.abstractText?.includes("off-target")).map(a => ({ pmid: a.pmid, title: a.title }));`;

const text = (value: string): ToolContentPart => ({ type: "text", text: value || '""' });

function callerOf(ctx: ToolHandlerContext) {
  if (!ctx.responseIdentity || !ctx.toolCallId)
    throw new Error("A connection tool needs the model response that called it");
  return {
    threadId: ctx.threadId,
    turnId: ctx.turnId,
    modelResponseId: ctx.responseIdentity.modelResponseId,
    toolCallId: ctx.toolCallId,
    signal: ctx.signal,
  };
}

function unknownTool(name: string, held: readonly string[]): string {
  const available = held.length
    ? `Available tools: ${held.join(", ")}.`
    : "No tools are available here.";
  return `This chat holds no tool ${JSON.stringify(name)}. ${available}`;
}

async function describeTools(
  connections: ConnectionsPort,
  ctx: ToolHandlerContext,
  names: string[],
): Promise<{ result: McpDescribeResult; isError: boolean }> {
  const builtin: McpDescribeResult = { items: [], text: "" };
  const external: string[] = [];
  const definitions: string[] = [];
  const deferred = ctx.deferredTools ?? [];
  const held = deferred.map((tool) => tool.name);
  for (const name of names) {
    const tool = deferred.find((tool) => tool.name === name);
    if (tool) {
      builtin.items.push({ name, kind: "tool", connection: null, tool: name });
      definitions.push(`${name} — ${tool.description}\n${renderInputSchema(tool)}`);
    } else if (!ctx.connectionGrant?.describe) {
      builtin.items.push({ name, kind: "unknown", connection: null, tool: null });
      definitions.push(unknownTool(name, held));
    } else {
      external.push(name);
    }
  }

  builtin.text = definitions.join("\n\n---\n\n");
  if (!external.length) {
    return { result: builtin, isError: builtin.items.every((item) => item.kind === "unknown") };
  }
  const described = await connections.describe(callerOf(ctx), {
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
          "Read a deferred built-in or connection tool's description and input schema. Pass a connection name to list its tools.",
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
          const { result, isError } = await connections.run(callerOf(ctx), {
            code: (input as z.output<typeof RunInputSchema>).code,
            emit: (event) => ctx.emitConnectionCall?.(event),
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
          "Call a deferred built-in by name or a connection tool by <connection>/<tool>. Use mcp_describe for its input schema.",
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
          const held = ctx.deferredTools?.map((tool) => tool.name) ?? [];
          if (!ctx.connectionGrant?.call) {
            const result: McpCallResult = {
              id: parsed.tool,
              arguments: parsed.arguments as JsonObject,
              connection: null,
              tool: null,
              recordId: null,
              outcome: "unknown_tool",
              code: "mcp_unknown_tool",
              message: unknownTool(parsed.tool, held),
            };
            return { isError: true as const, output: result };
          }
          const { result, isError } = await connections.call(callerOf(ctx), {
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
